import test from "node:test";
import assert from "node:assert/strict";
import { indexedDB, IDBObjectStore } from "fake-indexeddb";
import {
  durableStudyReply, cancelDurableStudyReply,
} from "../src/ai/durableStudyReply.ts";
import {
  clearReplyRecoveries, finishReplyRecovery, getReplyRecovery, listReplyRecoveries,
  prepareReplyRecovery, replyJobIdentity, storeReplyResponse,
  stopReplyRecovery,
  type ReplyRecoveryIdentity, type ReplyRecoveryRecord,
} from "../src/ai/replyRecoveryStorage.ts";
import { askClaude, retryStudyReplyCancellations } from "../src/ai/studyApi.ts";
import { saveHistorySession, deleteHistorySession } from "../src/localStudyStorage.ts";
import { encodeStudyStreamEvent } from "../shared/studyStreamEvents.ts";
import type { TeachingReplySnapshot } from "../shared/teachingReply.ts";

// Every transport terminates at a local double. The fixtures deliberately use
// real IndexedDB history/recovery stores, and no provider or credentials.
Object.defineProperty(globalThis, "indexedDB", { value: indexedDB, configurable: true });
const generation = "student-turn";
const originalBody = () => ({ subject: "math", mode: "solve", messages: [{ role: "user", content: "Original question" }], thinking: false });
const answer = { content: [{ type: "text", text: "Complete answer" }], usage: { remaining: 9 } };
const response = { statusCode: 200, body: JSON.stringify(answer) };
const transient = () => Object.assign(new Error("offline"), { reason: "network_error" });
const missing = () => Object.assign(new Error("missing receipt"), { reason: "study_job_not_found", status: 404 });
const noPause = async () => {};
const completed = (jobId: string) => ({ jobId, status: "succeeded", response });

async function fixture(ownerId: string, sessionId = "session"): Promise<ReplyRecoveryIdentity> {
  await clearReplyRecoveries(ownerId);
  await saveHistorySession({ ownerId, id: sessionId, updatedAt: new Date().toISOString(), messages: [
    { id: "student", role: "user", displayText: "Original question" },
    { id: "reply", role: "assistant", displayText: "", generationStatus: "incomplete" },
  ] }, { prune: false });
  return { ownerId, sessionId, studentMessageId: "student", replyMessageId: "reply", kind: "reply", snapshot: { messages: [{ role: "user", content: "Original question" }] } };
}

async function ageRecord(record: ReplyRecoveryRecord, createdAt: number) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("studywam-reply-recovery-v1", 1);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("pending", "readwrite");
      tx.objectStore("pending").put({ ...record, createdAt });
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

function pauseFirstIdentityDigest() {
  const descriptor = Object.getOwnPropertyDescriptor(crypto.subtle, "digest");
  const original = crypto.subtle.digest.bind(crypto.subtle);
  let first = true;
  let release!: () => void; let entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  Object.defineProperty(crypto.subtle, "digest", { configurable: true,
    value: async (algorithm: AlgorithmIdentifier, bytes: BufferSource) => {
      if (first) { first = false; entered(); await gate; }
      return original(algorithm, bytes);
    } });
  return { started, release, restore() {
    if (descriptor) Object.defineProperty(crypto.subtle, "digest", descriptor);
    else Reflect.deleteProperty(crypto.subtle, "digest");
  } };
}

test("account erasure fences a recovery preparation paused in identity hashing and permits a fresh later turn", async () => {
  const identity = await fixture("durable-account-erasure-hash-race");
  const digest = pauseFirstIdentityDigest();
  const preparing = prepareReplyRecovery(identity, generation, "solve", originalBody());
  const rejected = assert.rejects(preparing, { reason: "study_job_cancelled" });
  try {
    await digest.started;
    await clearReplyRecoveries(identity.ownerId);
    digest.release();
    await rejected;
    assert.equal(await getReplyRecovery(identity.ownerId, generation), undefined, "a late old preparation cannot recreate erased private input");
    assert.deepEqual(await listReplyRecoveries(identity.ownerId), []);
    const fresh = await prepareReplyRecovery(identity, "new-explicit-turn", "solve", originalBody());
    assert.equal(fresh.state, "pending");
    assert.deepEqual(fresh.snapshot, identity.snapshot);
    assert.deepEqual((await listReplyRecoveries(identity.ownerId)).map(record => record.generationKey), ["new-explicit-turn"]);
  } finally { digest.release(); digest.restore(); await preparing.catch(() => {}); }
});

test("Stop admitted while identity hashing is paused wins over late preparation and blocks foreground admission", async () => {
  const identity = await fixture("durable-stop-hash-race");
  const digest = pauseFirstIdentityDigest();
  const preparing = prepareReplyRecovery(identity, generation, "solve", originalBody());
  try {
    await digest.started;
    const stopped = await stopReplyRecovery(identity.ownerId, generation, { ...identity, mode: "solve" });
    assert.equal(stopped!.state, "stopped");
    digest.release();
    const record = await preparing;
    assert.equal(record.state, "stopped", "the final IndexedDB transaction must observe the intervening tombstone");
    assert.equal(record.jobId, stopped!.jobId);
    assert.deepEqual(record.body, {}); assert.deepEqual(record.snapshot, {});
    await assert.rejects(durableStudyReply(originalBody(), identity, generation, "solve", async () => {
      assert.fail("returning to the foreground must not admit the stopped hash-race task");
    }), { reason: "study_job_cancelled" });
    assert.equal((await listReplyRecoveries(identity.ownerId)).length, 1);
  } finally { digest.release(); digest.restore(); await preparing.catch(() => {}); }
});

test("lost admission plus status 404 resubmits the persisted original body with the same job identity", async () => {
  const identity = await fixture("durable-lost-admission");
  const body = originalBody();
  const submissions: Record<string, unknown>[] = [];
  const methods: string[] = [];
  let statusCount = 0;
  let firstAdmission = true;
  const request = async (path: string, init: RequestInit) => {
    methods.push(String(init.method));
    const record = await getReplyRecovery(identity.ownerId, generation);
    assert.ok(record, "durable input must exist before the first network call");
    if (init.method === "GET") {
      assert.equal(path, `/api/study-reply-status?jobId=${record.jobId}`);
      statusCount++;
      if (statusCount === 1) throw missing();
      return completed(record.jobId);
    }
    assert.equal(path, "/api/study-reply-submit");
    submissions.push(JSON.parse(String(init.body)));
    if (firstAdmission) {
      firstAdmission = false;
      body.messages[0].content = "Changed after losing admission response";
      throw transient();
    }
    return { jobId: record.jobId, status: "queued", transport: "queue" };
  };
  assert.deepEqual(await durableStudyReply(body, identity, generation, "solve", request, { pause: noPause }), answer);
  assert.equal(submissions.length, 2);
  assert.deepEqual(submissions[0], submissions[1], "a late local mutation must not change the admitted task");
  assert.deepEqual(submissions[0], { ...originalBody(), durable: true, recoveryProtocol: 1, jobId: await replyJobIdentity(identity.ownerId, generation) });
  assert.equal(statusCount, 2);
  assert.deepEqual(methods, ["POST", "GET", "POST", "GET"], "only the newly created attempt skips its first status read");
});

test("a fresh submit conflict reconnects by status with the same persisted job and no second POST", async () => {
  const identity = await fixture("durable-fresh-conflict");
  const calls: string[] = [];
  let admittedBody: Record<string, unknown> | undefined;
  const result = await durableStudyReply(originalBody(), identity, generation, "solve", async (path, init) => {
    calls.push(`${init.method} ${path}`);
    const persisted = (await getReplyRecovery(identity.ownerId, generation))!;
    if (init.method === "POST") {
      admittedBody = JSON.parse(String(init.body));
      assert.equal(path, "/api/study-reply-submit");
      assert.deepEqual(admittedBody, persisted.body);
      throw Object.assign(new Error("first response raced another admission"), { status: 409, reason: "study_job_already_running" });
    }
    assert.equal(path, `/api/study-reply-status?jobId=${persisted.jobId}`);
    assert.equal(admittedBody?.jobId, persisted.jobId);
    return completed(persisted.jobId);
  }, { pause: noPause });
  assert.deepEqual(result, answer);
  assert.deepEqual(calls, ["POST /api/study-reply-submit", `GET /api/study-reply-status?jobId=${admittedBody?.jobId}`]);
});

test("restarting a failed submission cannot replace the original body or generation identity", async () => {
  const identity = await fixture("durable-restart-submit");
  let firstBody: Record<string, unknown> | undefined;
  await assert.rejects(durableStudyReply(originalBody(), identity, generation, "solve", async (_path, init) => {
    if (init.method === "GET") throw missing();
    firstBody = JSON.parse(String(init.body));
    throw Object.assign(new Error("permission denied"), { status: 403 });
  }, { pause: noPause }), { status: 403 });
  let nextBody: Record<string, unknown> | undefined;
  let admitted = false;
  const result = await durableStudyReply({ ...originalBody(), messages: [{ role: "user", content: "Changed retry context" }] },
    { ...identity, snapshot: { changed: true } }, generation, "solve", async (_path, init) => {
      if (init.method === "GET") { if (!admitted) throw missing(); return completed(String(firstBody!.jobId)); }
      nextBody = JSON.parse(String(init.body)); admitted = true;
      return { jobId: nextBody!.jobId, status: "queued", transport: "queue" };
    }, { pause: noPause });
  assert.deepEqual(result, answer);
  assert.deepEqual(nextBody, firstBody);
  assert.deepEqual((await getReplyRecovery(identity.ownerId, generation))!.snapshot, identity.snapshot);
});

test("a dropped read-only observer reopens the same task without another admission", async () => {
  const identity = await fixture("durable-observer-drop");
  await prepareReplyRecovery(identity, generation, "solve", originalBody());
  const jobId = await replyJobIdentity(identity.ownerId, generation);
  const observations: string[] = [];
  let statusReads = 0;
  const result = await durableStudyReply(originalBody(), identity, generation, "solve", async (path, init) => {
    assert.equal(init.method, "GET", "existing durable tasks must never be re-admitted on observer loss");
    assert.equal(path, `/api/study-reply-status?jobId=${jobId}`);
    statusReads++;
    return { jobId, status: "running", transport: "queue" };
  }, { pause: noPause, openStream: async id => {
    observations.push(id);
    if (observations.length === 1) throw transient();
    return answer;
  } });
  assert.deepEqual(result, answer);
  assert.deepEqual(observations, [jobId, jobId]);
  assert.equal(statusReads, 2);
  assert.deepEqual((await getReplyRecovery(identity.ownerId, generation))!.response, response);
});

test("observer replay rebuilds the teaching projector instead of appending its original prefix", async () => {
  const identity = await fixture("durable-projector-replay");
  await prepareReplyRecovery(identity, generation, "solve", originalBody());
  const jobId = await replyJobIdentity(identity.ownerId, generation);
  const full = { content: [{ type: "text", text: "Kept remainder" }], usage: { remaining: 9 } };
  const snapshots: Array<{ text: string; delivery?: string }> = [];
  const paths: string[] = [];
  let streamCount = 0;
  let firstChannel: ReadableStreamDefaultController<Uint8Array> | undefined;
  const result = await askClaude(originalBody().messages, "math", "solve", "offline-token", "default", {
    generationKey: generation, recovery: identity,
    replyContext: { student: "Original question", evaluation: false },
    onReply(reply: TeachingReplySnapshot, delivery) {
      snapshots.push({ text: reply.displayText, delivery });
      if (delivery === "delta" && streamCount === 1) firstChannel!.error(transient());
    },
    fetchImpl: async (path, init) => {
      paths.push(String(path));
      assert.equal(init?.method, "GET");
      if (String(path).includes("study-reply-status")) return Response.json({ jobId, status: "running", transport: "queue" });
      assert.equal(String(path), `/api/study-reply-stream?jobId=${jobId}`);
      streamCount++;
      const body = new ReadableStream<Uint8Array>({ start(channel) {
        const start = encodeStudyStreamEvent("start", { requestId: jobId });
        if (streamCount === 1) {
          firstChannel = channel;
          channel.enqueue(new TextEncoder().encode(start + encodeStudyStreamEvent("delta", { text: "Kept " })));
          return;
        }
        channel.enqueue(new TextEncoder().encode(start + encodeStudyStreamEvent("delta", { text: "Kept remainder" })
          + encodeStudyStreamEvent("done", { finishReason: "stop", result: full })));
        channel.close();
      } });
      return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
    },
  });
  assert.equal(streamCount, 2);
  assert.equal(paths.length, 4);
  assert.equal(result.reply?.displayText, "Kept remainder");
  assert.deepEqual(snapshots.filter(row => row.delivery === "delta").map(row => row.text), ["Kept", "Kept remainder"]);
  assert.equal(snapshots.some(row => row.text.includes("Kept Kept")), false);
  assert.deepEqual((await getReplyRecovery(identity.ownerId, generation))!.response, { statusCode: 200, body: JSON.stringify(full) });
});

test("a structured observer reconnect resets the caller's raw preview before replay from zero", async () => {
  const identity = await fixture("durable-structured-preview-reset");
  const jobId = await replyJobIdentity(identity.ownerId, generation);
  const canonical = '{"verdict":"Kept remainder","next":"Compare the constant"}';
  const full = { content: [{ type: "text", text: canonical }] };
  const prefixes: string[] = [];
  let rawPreview = ""; let resets = 0; let streamCount = 0;
  let firstChannel: ReadableStreamDefaultController<Uint8Array> | undefined;
  const result = await askClaude(originalBody().messages, "math", "explain", "offline-token", "default", {
    generationKey: generation, recovery: identity, timingStructured: true,
    onStructuredReset() { resets++; rawPreview = ""; },
    onStructuredDelta(delta) {
      rawPreview += delta; prefixes.push(rawPreview);
      if (streamCount === 1) firstChannel!.error(transient());
    },
    fetchImpl: async (path, init) => {
      assert.equal(init?.method, "GET", "structured reconnect must not submit another task");
      if (String(path).includes("study-reply-status")) return Response.json({ jobId, status: "running", transport: "observer" });
      assert.equal(String(path), `/api/study-reply-stream?jobId=${jobId}`);
      streamCount++;
      return new Response(new ReadableStream<Uint8Array>({ start(channel) {
        const start = encodeStudyStreamEvent("start", { requestId: jobId });
        if (streamCount === 1) {
          firstChannel = channel;
          channel.enqueue(new TextEncoder().encode(start + encodeStudyStreamEvent("delta", { text: '{"verdict":"Kept' })));
          return;
        }
        channel.enqueue(new TextEncoder().encode(start + encodeStudyStreamEvent("delta", { text: canonical })
          + encodeStudyStreamEvent("done", { finishReason: "stop", result: full })));
        channel.close();
      } }), { headers: { "Content-Type": "text/event-stream" } });
    },
  });
  assert.equal(streamCount, 2);
  assert.equal(resets, 2, "each subscription explicitly resets its projection accumulator");
  assert.deepEqual(prefixes, ['{"verdict":"Kept', canonical]);
  assert.equal(rawPreview, canonical);
  assert.equal(result.text, canonical);
});

test("a locally cached full response replays after history save failure without any request", async () => {
  const identity = await fixture("durable-full-cache");
  const jobId = await replyJobIdentity(identity.ownerId, generation);
  let calls = 0;
  assert.deepEqual(await durableStudyReply(originalBody(), identity, generation, "solve", async () => {
    calls++; return completed(jobId);
  }), answer);
  assert.equal(calls, 1);
  assert.deepEqual(await durableStudyReply({ changed: true }, identity, generation, "solve", async () => {
    assert.fail("cached response must never request or submit again");
  }), answer);
  assert.equal((await getReplyRecovery(identity.ownerId, generation))!.state, "complete", "only the save acknowledgement can retire a result");
});

test("confirmed history save retires private data and can retrieve only the same server receipt", async () => {
  const identity = await fixture("durable-save-retirement");
  await prepareReplyRecovery(identity, generation, "solve", originalBody());
  await storeReplyResponse(identity.ownerId, generation, response);
  await finishReplyRecovery(identity.ownerId, generation);
  const record = (await getReplyRecovery(identity.ownerId, generation))!;
  assert.equal(record.state, "saved");
  assert.deepEqual(record.body, {});
  assert.deepEqual(record.snapshot, {});
  assert.equal(record.response, undefined);
  let requests = 0;
  assert.deepEqual(await durableStudyReply(originalBody(), identity, generation, "solve", async (path, init) => {
    requests++; assert.equal(init.method, "GET");
    assert.equal(path, `/api/study-reply-status?jobId=${record.jobId}`);
    return completed(record.jobId);
  }), answer);
  assert.equal(requests, 1, "retired metadata permits receipt lookup, never another provider admission");
});

test("a retired saved receipt that is now 404 fails closed without resubmission", async () => {
  const identity = await fixture("durable-retired-404");
  await prepareReplyRecovery(identity, generation, "solve", originalBody());
  await storeReplyResponse(identity.ownerId, generation, response);
  await finishReplyRecovery(identity.ownerId, generation);
  const record = (await getReplyRecovery(identity.ownerId, generation))!;
  let requests = 0;
  await assert.rejects(durableStudyReply({ changed: "cannot resurrect this task" }, identity, generation, "solve", async (path, init) => {
    requests++; assert.equal(init.method, "GET");
    assert.equal(path, `/api/study-reply-status?jobId=${record.jobId}`);
    throw missing();
  }, { pause: noPause }), { reason: "study_reply_expired" });
  assert.equal(requests, 1);
  assert.deepEqual((await getReplyRecovery(identity.ownerId, generation))!.body, {});
});

test("explicit Stop before admission creates a same-job tombstone and sends cancellation with its mode", async () => {
  const identity = await fixture("durable-stop-before-admission");
  const jobId = await replyJobIdentity(identity.ownerId, generation);
  const receipt = await cancelDurableStudyReply(identity.ownerId, generation, async (path, init) => {
    assert.equal(path, "/api/study-reply-cancel");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(String(init.body)), { jobId, mode: "solve" });
    assert.equal((await getReplyRecovery(identity.ownerId, generation))!.state, "stopped", "Stop must be durable before sending cancel");
    return { jobId, cancelled: true };
  }, { ...identity, mode: "solve" });
  assert.deepEqual(receipt, { jobId, cancelled: true });
  const record = (await getReplyRecovery(identity.ownerId, generation))!;
  assert.equal(record.cancelAck, true);
  assert.deepEqual(record.body, {});
  assert.deepEqual(record.snapshot, {});
  await assert.rejects(durableStudyReply(originalBody(), identity, generation, "solve", async () => {
    assert.fail("a stopped turn must not submit when foreground returns");
  }), { reason: "study_job_cancelled" });
});

test("offline Stop persists an owner-scoped cancel outbox, rejects a late answer and retries only cancel", async () => {
  const identity = await fixture("durable-offline-cancel");
  const other = await fixture("durable-offline-cancel-other");
  const record = await prepareReplyRecovery(identity, generation, "solve", originalBody());
  const otherRecord = await prepareReplyRecovery(other, generation, "chat", originalBody());
  await assert.rejects(cancelDurableStudyReply(identity.ownerId, generation, async () => { throw transient(); }), { reason: "network_error" });
  await assert.rejects(cancelDurableStudyReply(other.ownerId, generation, async () => { throw transient(); }), { reason: "network_error" });
  await assert.rejects(storeReplyResponse(identity.ownerId, generation, response), { reason: "study_job_cancelled" });
  assert.equal((await getReplyRecovery(identity.ownerId, generation))!.cancelAck, false);
  const sent: unknown[] = [];
  const fetchImpl: typeof fetch = async (path, init) => {
    assert.equal(String(path), "/api/study-reply-cancel");
    assert.equal(init?.method, "POST");
    sent.push(JSON.parse(String(init?.body)));
    return Response.json({ jobId: record.jobId, cancelled: true });
  };
  await retryStudyReplyCancellations(identity.ownerId, "offline-token", { fetchImpl, isCurrent: () => true });
  await retryStudyReplyCancellations(identity.ownerId, "offline-token", { fetchImpl, isCurrent: () => true });
  assert.deepEqual(sent, [{ jobId: record.jobId, mode: "solve" }], "the acknowledged outbox must not re-send or generate an answer");
  assert.notEqual(otherRecord.jobId, record.jobId);
  assert.equal((await getReplyRecovery(other.ownerId, generation))!.cancelAck, false, "another account's outbox must remain untouched");
  assert.equal((await getReplyRecovery(identity.ownerId, generation))!.response, undefined);
});

test("an account switch prevents cancellation outbox delivery with the previous token", async () => {
  const identity = await fixture("durable-switched-account");
  await prepareReplyRecovery(identity, generation, "solve", originalBody());
  await assert.rejects(cancelDurableStudyReply(identity.ownerId, generation, async () => { throw transient(); }));
  await retryStudyReplyCancellations(identity.ownerId, "offline-token", {
    isCurrent: () => false,
    fetchImpl: async () => { assert.fail("switched account must not make any request"); },
  });
  assert.equal((await getReplyRecovery(identity.ownerId, generation))!.cancelAck, false);
});

test("same generation keys in different accounts cannot share tasks or cached responses", async () => {
  const alice = await fixture("durable-isolation-alice");
  const bob = await fixture("durable-isolation-bob");
  const aliceRecord = await prepareReplyRecovery(alice, generation, "solve", originalBody());
  const bobRecord = await prepareReplyRecovery(bob, generation, "solve", originalBody());
  assert.notEqual(aliceRecord.jobId, bobRecord.jobId);
  await storeReplyResponse(alice.ownerId, generation, response);
  const bobAnswer = { content: [{ type: "text", text: "Bob's answer" }] };
  let requests = 0;
  assert.deepEqual(await durableStudyReply(originalBody(), bob, generation, "solve", async path => {
    requests++; assert.equal(path, `/api/study-reply-status?jobId=${bobRecord.jobId}`);
    return { jobId: bobRecord.jobId, status: "succeeded", response: { statusCode: 200, body: JSON.stringify(bobAnswer) } };
  }), bobAnswer);
  assert.equal(requests, 1);
  assert.deepEqual((await getReplyRecovery(alice.ownerId, generation))!.response, response);
  assert.deepEqual((await listReplyRecoveries(alice.ownerId)).map(row => row.ownerId), [alice.ownerId]);
});

test("missing and deleted history fail closed before any admission, status request or cached projection", async () => {
  const missingIdentity: ReplyRecoveryIdentity = { ownerId: "durable-missing-history", sessionId: "missing", studentMessageId: "student", replyMessageId: "reply", kind: "reply", snapshot: {} };
  await assert.rejects(durableStudyReply(originalBody(), missingIdentity, generation, "solve", async () => {
    assert.fail("missing history cannot start or retrieve a generation");
  }), { reason: "history_deleted" });
  assert.equal(await getReplyRecovery(missingIdentity.ownerId, generation), undefined);
  const identity = await fixture("durable-deleted-history");
  await prepareReplyRecovery(identity, generation, "solve", originalBody());
  await storeReplyResponse(identity.ownerId, generation, response);
  await deleteHistorySession(identity.ownerId, identity.sessionId);
  await assert.rejects(durableStudyReply(originalBody(), identity, generation, "solve", async () => {
    assert.fail("deleted history cannot retrieve even a cached answer");
  }), { reason: "history_deleted" });
});

test("history deleted during observation tombstones the task and discards its late result", async () => {
  const identity = await fixture("durable-delete-during-observation");
  const jobId = await replyJobIdentity(identity.ownerId, generation);
  await assert.rejects(durableStudyReply(originalBody(), identity, generation, "solve", async () => ({ jobId, status: "running" }), {
    openStream: async () => { await deleteHistorySession(identity.ownerId, identity.sessionId); return answer; },
    pause: noPause,
  }), { reason: "study_job_cancelled" });
  const record = (await getReplyRecovery(identity.ownerId, generation))!;
  assert.equal(record.state, "stopped");
  assert.equal(record.response, undefined);
  assert.deepEqual(record.body, {});
});

test("an expired recovery never probes 404 or re-admits beyond the receipt retention boundary", async () => {
  const identity = await fixture("durable-expired-recovery");
  const record = await prepareReplyRecovery(identity, generation, "solve", originalBody());
  await ageRecord(record, Date.now() - 7 * 24 * 60 * 60_000 - 1000);
  await assert.rejects(durableStudyReply(originalBody(), identity, generation, "solve", async () => {
    assert.fail("expired recovery must not recreate a possibly charged task after server receipt expiry");
  }), { reason: "study_reply_expired" });
  assert.deepEqual(await listReplyRecoveries(identity.ownerId), []);
  const expired = (await getReplyRecovery(identity.ownerId, generation))!;
  assert.equal(expired.state, "expired");
  assert.deepEqual(expired.body, {});
  assert.deepEqual(expired.snapshot, {});
  assert.equal(expired.response, undefined);
  assert.equal(expired.jobId, record.jobId, "retired expired metadata preserves the no-duplicate identity");
});

test("the default pause aborts without window and leaves the durable task resumable", async () => {
  assert.equal(typeof window, "undefined");
  const identity = await fixture("durable-node-default-pause");
  await prepareReplyRecovery(identity, generation, "solve", originalBody());
  const jobId = await replyJobIdentity(identity.ownerId, generation);
  const controller = new AbortController();
  let requests = 0;
  await assert.rejects(durableStudyReply(originalBody(), identity, generation, "solve", async (_path, init) => {
    requests++; assert.equal(init.method, "GET");
    setTimeout(() => controller.abort(), 5);
    return { jobId, status: "running" };
  }, { signal: controller.signal }), { name: "AbortError" });
  assert.equal(requests, 1);
  assert.equal((await getReplyRecovery(identity.ownerId, generation))!.state, "pending", "subscription abort cannot tombstone the executor");
  assert.deepEqual(await durableStudyReply(originalBody(), identity, generation, "solve", async (_path, init) => {
    assert.equal(init.method, "GET"); return completed(jobId);
  }), answer);
});

test("temporary network and service failures retry status against the same job without a new POST", async () => {
  const identity = await fixture("durable-temporary-network");
  await prepareReplyRecovery(identity, generation, "solve", originalBody());
  const jobId = await replyJobIdentity(identity.ownerId, generation);
  const paths: string[] = [];
  const delays: number[] = [];
  assert.deepEqual(await durableStudyReply(originalBody(), identity, generation, "solve", async (path, init) => {
    paths.push(path); assert.equal(init.method, "GET");
    if (paths.length === 1) throw transient();
    if (paths.length === 2) throw Object.assign(new Error("temporary storage outage"), { reason: "study_job_storage_unavailable", status: 503 });
    return completed(jobId);
  }, { pause: async ms => { delays.push(ms); } }), answer);
  assert.deepEqual(paths, Array(3).fill(`/api/study-reply-status?jobId=${jobId}`));
  assert.deepEqual(delays, [2000, 4000]);
});

test("a failed full receipt stays terminal and cannot restart a provider request", async () => {
  const identity = await fixture("durable-terminal-failure");
  const jobId = await replyJobIdentity(identity.ownerId, generation);
  const failedResponse = { statusCode: 502, body: JSON.stringify({ reason: "ai_provider_error", error: "Provider failed", usageRefunded: true }) };
  await assert.rejects(durableStudyReply(originalBody(), identity, generation, "solve", async () => ({ jobId, status: "failed", response: failedResponse }), { pause: noPause }), { reason: "ai_provider_error", terminalJob: true, usageRefunded: true });
  assert.equal((await getReplyRecovery(identity.ownerId, generation))!.state, "failed");
  await assert.rejects(durableStudyReply(originalBody(), identity, generation, "solve", async () => {
    assert.fail("a stored terminal response must never resubmit");
  }), { reason: "ai_provider_error", terminalJob: true });
});

test("a server that returns live executor transport is rejected instead of falling back", async () => {
  const identity = await fixture("durable-reject-legacy-executor");
  const jobId = await replyJobIdentity(identity.ownerId, generation);
  await assert.rejects(durableStudyReply(originalBody(), identity, generation, "solve", async (_path, init) => {
    if (init.method === "GET") throw missing();
    return { jobId, status: "queued", transport: "stream" };
  }, { pause: noPause, openStream: async () => { assert.fail("a live executor must not be observed as durable"); } }), { reason: "study_durable_unavailable" });
});

test("durable API advertises streaming intent only when it opens a live delivery channel", async () => {
  for (const variant of ["reply", "context-only", "structured", "discovery", "nonstream"] as const) {
    const identity = await fixture(`durable-intent-${variant}`);
    let posted: Record<string, any> | undefined;
    const jobId = await replyJobIdentity(identity.ownerId, generation);
    await askClaude(originalBody().messages, "math", variant === "structured" ? "explain" : "solve", "offline-token", "default", {
      generationKey: generation, recovery: identity,
      ...(variant === "reply" ? { onReply: () => {}, replyContext: { student: "Original question", evaluation: false } } : {}),
      ...(variant === "context-only" ? { replyContext: { student: "Original question", evaluation: false } } : {}),
      ...(variant === "structured" ? { timingStructured: true, onStructuredDelta: () => {} } : {}),
      ...(variant === "discovery" ? { phase: "question_extraction" } : {}),
      fetchImpl: async (_path, init) => {
        assert.equal(init?.method, "POST", "fresh attempt sends one admission");
        posted = JSON.parse(String(init?.body)); return Response.json(completed(jobId));
      },
    });
    assert.equal(posted?.stream, ["context-only", "nonstream"].includes(variant) ? undefined : true, variant);
    assert.equal(posted?.durable, true);
    assert.deepEqual((await getReplyRecovery(identity.ownerId, generation))!.body, posted);
  }
});

test("durable SSE thinking moves solve, chat and explain progress to running before any delta", async () => {
  for (const mode of ["solve", "chat", "explain"] as const) {
    const identity = await fixture(`durable-thinking-progress-${mode}`);
    const jobId = await replyJobIdentity(identity.ownerId, generation);
    const progress: string[] = [], deltas: string[] = [];
    let thinkingCalls = 0;
    let channel!: ReadableStreamDefaultController<Uint8Array>;
    const pending = askClaude(originalBody().messages, "math", mode, "offline-token", "default", {
      generationKey: generation, recovery: identity,
      onProgress: value => { progress.push(value); },
      onThinking: () => { thinkingCalls++; },
      onReply: (reply, delivery) => { if (delivery === "delta") deltas.push(reply.displayText); },
      fetchImpl: async (_path, init) => {
        if (init?.method === "POST") {
          assert.equal(JSON.parse(String(init.body)).stream, true);
          return Response.json({ jobId, status: "queued", transport: "observer" });
        }
        return new Response(new ReadableStream<Uint8Array>({ start(c) {
          channel = c;
          c.enqueue(new TextEncoder().encode(encodeStudyStreamEvent("start", { requestId: jobId }) + encodeStudyStreamEvent("thinking", {})));
        } }), { headers: { "Content-Type": "text/event-stream" } });
      },
    });
    for (let n = 0; n < 100 && !thinkingCalls; n++) await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(thinkingCalls, 1, mode); assert.equal(progress.at(-1), "running", mode);
    assert.deepEqual(deltas, [], "thinking must not be inserted into answer text");
    channel.enqueue(new TextEncoder().encode(encodeStudyStreamEvent("delta", { text: "Complete answer" })
      + encodeStudyStreamEvent("done", { finishReason: "stop", result: answer })));
    channel.close(); await pending;
  }
});

test("new streaming preferences do not rewrite an existing recovery body or job identity", async () => {
  const identity = await fixture("durable-existing-intent");
  const original = await prepareReplyRecovery(identity, generation, "solve", { ...originalBody(), stream: false });
  let posted: unknown;
  const result = await askClaude([{ role: "user", content: "Changed retry context" }], "math", "solve", "offline-token", "default", {
    generationKey: generation, recovery: identity, onReply: () => {},
    fetchImpl: async (_path, init) => {
      if (init?.method === "GET") return Response.json({ reason: "study_job_not_found", error: "Missing" }, { status: 404 });
      posted = JSON.parse(String(init?.body)); return Response.json(completed(original.jobId));
    },
  });
  assert.equal(result.text, "Complete answer");
  assert.deepEqual(posted, original.body);
  assert.equal((await getReplyRecovery(identity.ownerId, generation))!.jobId, original.jobId);
});


test("long polling reads full history a constant number of times while checking cancellation every poll", async () => {
  const identity = await fixture("durable-poll-history-cost");
  const original = IDBObjectStore.prototype.get;
  let historyReads = 0, recoveryReads = 0, polls = 0;
  IDBObjectStore.prototype.get = function (key) {
    if (this.name === "study-sessions") historyReads++;
    if (this.name === "pending") recoveryReads++;
    return original.call(this, key);
  };
  try {
    const result = await durableStudyReply(originalBody(), identity, generation, "solve", async (_path, init) => {
      const jobId = (await getReplyRecovery(identity.ownerId, generation))!.jobId;
      if (init.method === "POST") return { jobId, status: "queued" };
      polls++;
      return polls < 40 ? { jobId, status: "running" } : completed(jobId);
    }, { pause: noPause });
    assert.deepEqual(result, answer);
    assert.equal(polls, 40);
    assert.ok(historyReads <= 4, `history reads ${historyReads} must not grow with polls`);
    assert.ok(recoveryReads >= 40, "lightweight attempt/cancellation fence remains on every poll");
  } finally { IDBObjectStore.prototype.get = original; }
});

test("poll terminal response cannot project after history deletion", async () => {
  const identity = await fixture("durable-poll-terminal-delete");
  await assert.rejects(durableStudyReply(originalBody(), identity, generation, "solve", async (_path, init) => {
    const jobId = (await getReplyRecovery(identity.ownerId, generation))!.jobId;
    if (init.method === "POST") return { jobId, status: "queued" };
    await deleteHistorySession(identity.ownerId, identity.sessionId);
    return completed(jobId);
  }, { pause: noPause }), { reason: "study_job_cancelled" });
  assert.equal((await getReplyRecovery(identity.ownerId, generation))!.response, undefined);
});

test("stream disconnect after history deletion stops before a second subscription", async () => {
  const identity = await fixture("durable-disconnect-delete-history");
  let streams = 0, pauses = 0;
  await assert.rejects(durableStudyReply(originalBody(), identity, generation, "solve", async () => {
    const jobId = (await getReplyRecovery(identity.ownerId, generation))!.jobId;
    return { jobId, status: "running" };
  }, {
    openStream: async () => {
      streams++;
      await deleteHistorySession(identity.ownerId, identity.sessionId);
      throw transient();
    },
    pause: async () => { pauses++; },
  }), { reason: "study_job_cancelled" });
  assert.equal(streams, 1);
  assert.equal(pauses, 0);
  const record = await getReplyRecovery(identity.ownerId, generation);
  assert.equal(record!.state, "stopped");
  assert.equal(record!.response, undefined);
});
