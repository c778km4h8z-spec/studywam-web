import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { indexedDB, IDBObjectStore } from "fake-indexeddb";
import { mount } from "./support-dom.ts";
import { loadRuntimeHook } from "./helpers/loadRuntimeHook.ts";
import { durableStudyReply, cancelDurableStudyReply } from "../src/ai/durableStudyReply.ts";
import {
  clearReplyRecoveries, getReplyRecovery, listReplyRecoveries, prepareReplyRecovery,
  retryFailedReplyRecovery, stopReplyRecovery, storeReplyResponse,
  type ReplyRecoveryIdentity,
} from "../src/ai/replyRecoveryStorage.ts";
import { deleteHistorySession, saveHistorySession } from "../src/localStudyStorage.ts";

// Storage/transport peer checks use real IndexedDB and local HTTP doubles.
// The separately labelled hook check stubs askClaude only to inspect opt-in.
// No actual provider transport, account credentials, or paid call is used.
Object.defineProperty(globalThis, "indexedDB", { value: indexedDB, configurable: true });
const key = "session:student";
const requestBody = () => ({
  subject: "math", mode: "chat", thinking: true, webSearch: true,
  notebookContext: { notebookId: "fixture-book", studyMode: "explain", materialIds: ["fixture-page"] },
  messages: [{ role: "user", content: [{ type: "text", text: "Quoted source fixture; why does this step work?" }] }],
});
const failure = { statusCode: 502, body: JSON.stringify({ reason: "stream_failed", error: "Fixture terminal failure", usageRefunded: true }) };
const answer = { content: [{ type: "text", text: "Fixture successful retry" }], usage: { remaining: 8 } };
const response = { statusCode: 200, body: JSON.stringify(answer) };
const missing = () => Object.assign(new Error("Fixture receipt missing"), { reason: "study_job_not_found", status: 404 });
const noPause = async () => {};
const settledFailure = (jobId: string) => ({ jobId, executionStatus: "failed" as const, billingStatus: "refunded" as const });

function pauseNextHistoryRead() {
  const descriptor = Object.getOwnPropertyDescriptor(IDBObjectStore.prototype, "getAll")!;
  const original = IDBObjectStore.prototype.getAll;
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  let intercepted = false;
  Object.defineProperty(IDBObjectStore.prototype, "getAll", { ...descriptor,
    value(this: IDBObjectStore, ...args: unknown[]) {
      const request = Reflect.apply(original, this, args) as IDBRequest<unknown[]>;
      if (this.name !== "study-sessions" || intercepted) return request;
      intercepted = true;
      let handler: ((this: IDBRequest<unknown[]>, event: Event) => unknown) | null = null;
      Object.defineProperty(request, "onsuccess", { configurable: true,
        get() { return function(this: IDBRequest<unknown[]>, event: Event) {
          entered(); void gate.then(() => handler?.call(this, event));
        }; },
        set(value) { handler = value; },
      });
      return request;
    },
  });
  return { started, release, restore: () => Object.defineProperty(IDBObjectStore.prototype, "getAll", descriptor) };
}

async function fixture(label: string) {
  const ownerId = `combined-explicit-retry-peer-${label}`;
  await clearReplyRecoveries(ownerId);
  await saveHistorySession({ ownerId, id: "session", updatedAt: new Date().toISOString(), messages: [
    { id: "student", role: "user", displayText: "Fixture student turn" },
    { id: "reply", role: "assistant", displayText: "", generationStatus: "incomplete" },
  ] }, { prune: false });
  const identity: ReplyRecoveryIdentity = {
    ownerId, sessionId: "session", studentMessageId: "student", replyMessageId: "reply", kind: "reply",
    snapshot: { sourceSessionId: "session", sourceMessageId: "quoted-message", selectedText: "Fixture selected source" },
  };
  const pending = await prepareReplyRecovery(identity, key, "chat", requestBody());
  return { identity, pending };
}

test("peer explicit retry: simultaneous tabs converge on one fresh job and preserve canonical input", async () => {
  const { identity, pending } = await fixture("two-tabs");
  const failed = await storeReplyResponse(identity.ownerId, key, failure, pending.jobId, settledFailure(pending.jobId));
  const [a, b] = await Promise.all([
    retryFailedReplyRecovery(identity.ownerId, key, failed.jobId),
    retryFailedReplyRecovery(identity.ownerId, key, failed.jobId),
  ]);
  assert.notEqual(a.jobId, failed.jobId, "explicit terminal retry must have a fresh executor identity");
  assert.equal(a.jobId, b.jobId, "two confirmations of the same failed job must not create two executors");
  assert.equal(a.state, "pending");
  assert.deepEqual(a.body, { ...failed.body, jobId: a.jobId }, "quote/search/notebook/thinking input must remain immutable");
  assert.deepEqual(a.snapshot, failed.snapshot);
  assert.equal(a.replyMessageId, failed.replyMessageId);
  assert.equal((await getReplyRecovery(identity.ownerId, key))?.jobId, a.jobId);
  assert.deepEqual((await listReplyRecoveries(identity.ownerId)).map(record => record.jobId), [a.jobId], "archived failures cannot become automatic recoveries");
  assert.equal((await retryFailedReplyRecovery(identity.ownerId, key, failed.jobId)).jobId, a.jobId, "a stale same-failure confirmation reuses the admitted attempt");
});

test("peer explicit retry: old response and unfenced legacy response cannot overwrite the fresh attempt", async () => {
  const { identity, pending } = await fixture("late-response");
  await storeReplyResponse(identity.ownerId, key, failure, pending.jobId, settledFailure(pending.jobId));
  const next = await retryFailedReplyRecovery(identity.ownerId, key, pending.jobId);
  await assert.rejects(storeReplyResponse(identity.ownerId, key, response, pending.jobId));
  await assert.rejects(storeReplyResponse(identity.ownerId, key, response));
  const untouched = await getReplyRecovery(identity.ownerId, key);
  assert.equal(untouched?.jobId, next.jobId);
  assert.equal(untouched?.state, "pending");
  assert.equal(untouched?.response, undefined);
  await storeReplyResponse(identity.ownerId, key, response, next.jobId);
  const finished = await getReplyRecovery(identity.ownerId, key);
  assert.equal(finished?.jobId, next.jobId);
  assert.deepEqual(finished?.response, response);
});

test("peer explicit retry: pending, successful, stopped, and deleted histories cannot mint new executors", async () => {
  for (const state of ["pending", "complete", "stopped", "deleted"] as const) {
    const { identity, pending } = await fixture(`ineligible-${state}`);
    if (state === "complete") await storeReplyResponse(identity.ownerId, key, response, pending.jobId);
    if (state === "stopped") await stopReplyRecovery(identity.ownerId, key);
    if (state === "deleted") {
      await storeReplyResponse(identity.ownerId, key, failure, pending.jobId, settledFailure(pending.jobId));
      await deleteHistorySession(identity.ownerId, "session");
    }
    await assert.rejects(retryFailedReplyRecovery(identity.ownerId, key, pending.jobId), `${state} must fail closed`);
    assert.equal((await getReplyRecovery(identity.ownerId, key))?.jobId, pending.jobId);
  }
});

test("peer explicit retry: unknown execution and a newer student turn remain fenced", async () => {
  for (const reason of ["provider_result_unknown", "study_generation_uncertain", "study_job_interrupted", "study_job_wait_timeout", "study_job_cancelled"]) {
    const { identity, pending } = await fixture(`unknown-${reason}`);
    const unknown = { statusCode: 502, body: JSON.stringify({ reason, error: "Fixture unknown outcome" }) };
    await storeReplyResponse(identity.ownerId, key, unknown, pending.jobId, settledFailure(pending.jobId));
    await assert.rejects(retryFailedReplyRecovery(identity.ownerId, key, pending.jobId));
    assert.equal((await getReplyRecovery(identity.ownerId, key))?.jobId, pending.jobId);
    assert.deepEqual((await getReplyRecovery(identity.ownerId, key))?.response, unknown);
  }
  const { identity, pending } = await fixture("newer-student");
  await storeReplyResponse(identity.ownerId, key, failure, pending.jobId, settledFailure(pending.jobId));
  await saveHistorySession({ ownerId: identity.ownerId, id: "session", updatedAt: new Date().toISOString(), messages: [
    { id: "student", role: "user", displayText: "Fixture old turn" },
    { id: "new-student", role: "user", displayText: "Fixture newer turn" },
  ] }, { prune: false });
  await assert.rejects(retryFailedReplyRecovery(identity.ownerId, key, pending.jobId));
  assert.equal((await getReplyRecovery(identity.ownerId, key))?.jobId, pending.jobId);
});

test("peer explicit retry: account erasure during the history read cannot recreate private input", async () => {
  const { identity, pending } = await fixture("erasure-race");
  await storeReplyResponse(identity.ownerId, key, failure, pending.jobId, settledFailure(pending.jobId));
  const paused = pauseNextHistoryRead();
  const retrying = retryFailedReplyRecovery(identity.ownerId, key, pending.jobId);
  const rejected = assert.rejects(retrying, { reason: "study_job_cancelled" });
  try {
    await paused.started;
    await clearReplyRecoveries(identity.ownerId);
    paused.release();
    await rejected;
    assert.equal(await getReplyRecovery(identity.ownerId, key), undefined);
    assert.deepEqual(await listReplyRecoveries(identity.ownerId), []);
    const fresh = await prepareReplyRecovery(identity, "fresh-explicit-turn", "chat", requestBody());
    assert.equal(fresh.state, "pending", "the epoch fence must not permanently ban the account");
  } finally {
    paused.release(); paused.restore();
    await retrying.catch(() => {});
  }
});

test("peer explicit retry: a newer history turn arriving during rotation prevents old-turn admission", async () => {
  const { identity, pending } = await fixture("new-turn-race");
  await storeReplyResponse(identity.ownerId, key, failure, pending.jobId, settledFailure(pending.jobId));
  const paused = pauseNextHistoryRead();
  const retrying = retryFailedReplyRecovery(identity.ownerId, key, pending.jobId);
  try {
    await paused.started;
    await saveHistorySession({ ownerId: identity.ownerId, id: "session", updatedAt: new Date().toISOString(), messages: [
      { id: "student", role: "user", displayText: "Fixture old turn" },
      { id: "new-student", role: "user", displayText: "Fixture newer turn from another tab" },
    ] }, { prune: false });
    paused.release();
    await retrying.catch(() => {});
    let network = 0;
    await assert.rejects(durableStudyReply(requestBody(), identity, key, "chat", async () => {
      network++;
      throw Object.assign(new Error("Fixture old turn reached transport"), { reason: "fixture_forbidden_network" });
    }, { pause: noPause }));
    assert.equal(network, 0, "a stale historical read cannot admit or observe an old turn after a newer student message exists");
  } finally { paused.release(); paused.restore(); await retrying.catch(() => {}); }
});

test("peer explicit retry: an old status returned after rotation cannot adopt or overwrite the newer pointer", async () => {
  const { identity, pending } = await fixture("old-status");
  let release!: (status: Record<string, unknown>) => void, entered!: () => void;
  const gate = new Promise<Record<string, unknown>>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  let network = 0;
  const observing = durableStudyReply(requestBody(), identity, key, "chat", async (path, init) => {
    network++;
    assert.equal(init.method, "GET");
    assert.equal(path, `/api/study-reply-status?jobId=${pending.jobId}`);
    entered(); return gate;
  }, { pause: noPause });
  const rejected = assert.rejects(observing, { reason: "study_reply_attempt_changed" });
  await started;
  await storeReplyResponse(identity.ownerId, key, failure, pending.jobId, settledFailure(pending.jobId));
  const next = await retryFailedReplyRecovery(identity.ownerId, key, pending.jobId);
  release({ jobId: pending.jobId, status: "failed", response: failure });
  await rejected;
  assert.equal(network, 1, "a superseded observer cannot create any more HTTP calls");
  assert.equal((await getReplyRecovery(identity.ownerId, key))?.jobId, next.jobId);
  assert.equal((await getReplyRecovery(identity.ownerId, key))?.state, "pending");
  assert.equal((await getReplyRecovery(identity.ownerId, key))?.response, undefined);
});

test("peer explicit retry: automatic recovery and declined confirmation produce no new HTTP request", async () => {
  const { identity, pending } = await fixture("no-consent");
  await storeReplyResponse(identity.ownerId, key, failure, pending.jobId, settledFailure(pending.jobId));
  let network = 0, confirmations = 0;
  const request = async () => { network++; assert.fail("a retained terminal failure cannot silently request a new task"); };
  await assert.rejects(durableStudyReply(requestBody(), identity, key, "chat", request, {
    pause: noPause, confirmRetry: () => { confirmations++; return true; },
  }));
  assert.equal(confirmations, 0, "automatic reconnect must never ask to start another paid attempt");
  await assert.rejects(durableStudyReply(requestBody(), identity, key, "chat", request, {
    pause: noPause, retryFailed: true, confirmRetry: () => { confirmations++; return false; },
  }));
  assert.equal(confirmations, 1);
  assert.equal(network, 0);
  assert.equal((await getReplyRecovery(identity.ownerId, key))?.jobId, pending.jobId);
  assert.deepEqual((await getReplyRecovery(identity.ownerId, key))?.response, failure);
});

test("peer explicit retry: old cached failure without terminal accounting proof stays on the same job", async () => {
  for (const outcome of ["pending-billing", "pending-billing-with-refund", "unknown-execution", "wrong-job", "receipt-missing", "cancelled", "result-expired", "finalization-error"] as const) {
    const { identity, pending } = await fixture(`unproved-${outcome}`);
    const unpaidFailure = { statusCode: 502, body: JSON.stringify({ reason: "stream_failed", error: "Fixture terminal delivery failure" }) };
    await storeReplyResponse(identity.ownerId, key, unpaidFailure, pending.jobId);
    await assert.rejects(retryFailedReplyRecovery(identity.ownerId, key, pending.jobId), "state=failed alone cannot authorize another executor");
    let reads = 0, confirmations = 0;
    await assert.rejects(durableStudyReply(requestBody(), identity, key, "chat", async (path, init) => {
      reads++;
      assert.equal(init.method, "GET", "uncertain outcomes may be observed but cannot be submitted");
      assert.equal(path, `/api/study-reply-status?jobId=${pending.jobId}`);
      if (outcome === "receipt-missing") throw missing();
      return { jobId: outcome === "wrong-job" ? "wrong-fixture-job" : pending.jobId, status: "failed", response: outcome === "pending-billing-with-refund" ? failure : unpaidFailure,
        executionStatus: outcome === "unknown-execution" ? "needs_reconcile" : "failed",
        billingStatus: outcome === "pending-billing" || outcome === "pending-billing-with-refund" ? "pending" : "settled", cancelled: outcome === "cancelled",
        resultExpired: outcome === "result-expired", finalizationError: outcome === "finalization-error" ? "Fixture finalization uncertainty" : undefined };
    }, { retryFailed: true, confirmRetry: () => { confirmations++; return true; }, pause: noPause }));
    assert.equal(reads, 1);
    assert.equal(confirmations, 0, "user consent cannot repair missing execution/settlement evidence");
    assert.equal((await getReplyRecovery(identity.ownerId, key))?.jobId, pending.jobId);
  }
});

test("peer explicit retry: old cache obtains read-only failure proof before confirmation and one new admission", async () => {
  const { identity, pending } = await fixture("prove-old-cache");
  const failed = await storeReplyResponse(identity.ownerId, key, failure, pending.jobId);
  let oldReads = 0, confirmations = 0, submissions = 0, admitted = false;
  assert.deepEqual(await durableStudyReply(requestBody(), identity, key, "chat", async (path, init) => {
    if (path === `/api/study-reply-status?jobId=${pending.jobId}`) {
      oldReads++;
      assert.equal(init.method, "GET");
      assert.equal(confirmations, 0);
      return { jobId: pending.jobId, status: "failed", executionStatus: "failed", billingStatus: "settled", response: failure };
    }
    const current = await getReplyRecovery(identity.ownerId, key);
    assert.ok(current);
    assert.notEqual(current.jobId, pending.jobId);
    if (init.method === "GET") {
      assert.equal(path, `/api/study-reply-status?jobId=${current.jobId}`);
      if (!admitted) throw missing();
      return { jobId: current.jobId, status: "succeeded", response };
    }
    assert.equal(path, "/api/study-reply-submit");
    assert.deepEqual(JSON.parse(String(init.body)), { ...failed.body, jobId: current.jobId });
    submissions++; admitted = true;
    return { jobId: current.jobId, status: "queued", transport: "queue" };
  }, { retryFailed: true, confirmRetry: async () => {
    confirmations++;
    assert.equal(oldReads, 1);
    assert.equal((await getReplyRecovery(identity.ownerId, key))?.failureProof?.jobId, pending.jobId);
    return true;
  }, pause: noPause }), answer);
  assert.deepEqual({ oldReads, confirmations, submissions }, { oldReads: 1, confirmations: 1, submissions: 1 });
});

test("peer explicit retry: confirmed terminal failure admits exactly one new mock task and replays its result", async () => {
  const { identity, pending } = await fixture("confirmed");
  const failed = await storeReplyResponse(identity.ownerId, key, failure, pending.jobId, settledFailure(pending.jobId));
  let confirmations = 0;
  const submissions: Record<string, unknown>[] = [];
  let admitted = false;
  const request = async (path: string, init: RequestInit) => {
    const current = await getReplyRecovery(identity.ownerId, key);
    assert.ok(current);
    assert.notEqual(current.jobId, failed.jobId);
    if (init.method === "GET") {
      assert.equal(path, `/api/study-reply-status?jobId=${current.jobId}`);
      if (!admitted) throw missing();
      return { jobId: current.jobId, status: "succeeded", response };
    }
    assert.equal(path, "/api/study-reply-submit");
    submissions.push(JSON.parse(String(init.body)));
    admitted = true;
    return { jobId: current.jobId, status: "queued", transport: "queue" };
  };
  assert.deepEqual(await durableStudyReply({ ...requestBody(), thinking: false, webSearch: false }, identity, key, "chat", request, {
    pause: noPause, retryFailed: true, confirmRetry: () => { confirmations++; return true; },
  }), answer);
  assert.equal(confirmations, 1);
  assert.equal(submissions.length, 1);
  assert.deepEqual(submissions[0], { ...failed.body, jobId: submissions[0].jobId });
  assert.deepEqual(await durableStudyReply(requestBody(), identity, key, "chat", async () => {
    assert.fail("replaying the successful explicit attempt must add zero HTTP calls");
  }, { retryFailed: true, confirmRetry: () => { assert.fail("a successful task must never offer another paid retry"); } }), answer);
});

test("peer explicit retry: Stop after pointer rotation cancels the new executor and prevents future confirmation", async () => {
  const { identity, pending } = await fixture("stop-new-attempt");
  await storeReplyResponse(identity.ownerId, key, failure, pending.jobId, settledFailure(pending.jobId));
  const next = await retryFailedReplyRecovery(identity.ownerId, key, pending.jobId);
  let cancellations = 0;
  await cancelDurableStudyReply(identity.ownerId, key, async (path, init) => {
    cancellations++;
    assert.equal(path, "/api/study-reply-cancel");
    assert.deepEqual(JSON.parse(String(init.body)), { jobId: next.jobId, mode: "chat" });
    return { jobId: next.jobId, cancelled: true };
  });
  assert.equal(cancellations, 1);
  assert.equal((await getReplyRecovery(identity.ownerId, key))?.state, "stopped");
  await assert.rejects(retryFailedReplyRecovery(identity.ownerId, key, pending.jobId));
  await assert.rejects(durableStudyReply(requestBody(), identity, key, "chat", async () => {
    assert.fail("Stop must remain a tombstone after foreground/reload");
  }, { retryFailed: true, confirmRetry: () => { assert.fail("Stop cannot offer another attempt"); } }));
});

test("peer explicit retry hook stub: the actual Explain click event opts into consent, while first check does not", async () => {
  const calls: boolean[] = [];
  const loaded = await loadRuntimeHook<(deps: any) => any>("src/explain/useExplainSession.ts", {
    "src/ai/studyApi.ts": {
      retryStudyReplyCancellations: async () => {},
      askClaude: async (...args: unknown[]) => {
        calls.push((args[5] as { retryFailed?: boolean }).retryFailed === true);
        throw Object.assign(new Error("Fixture terminal failure"), { reason: "stream_failed", terminalJob: true });
      },
    },
    "src/ai/replyRecoveryStorage.ts": { listReplyRecoveries: async () => [] },
  });
  const noop = () => {};
  let api: any;
  let view: Awaited<ReturnType<typeof mount>> | undefined;
  try {
    function Probe() {
      api = loaded.hook({ historyOwnerId: "peer-explain-ui-owner", accessToken: "synthetic", subject: "math",
        refreshSession: async () => ({ access_token: "synthetic" }), clearSession: noop, authSessionMessage: "Expired",
        applyUsageResult: noop, canPersistHistory: () => true, persistExplainHistory: async () => true,
        makeSessionId: () => "peer-explain-ui-session", confirmStop: (run: () => void) => run(), maxImagesThisTurn: 4 });
      // ExplainCheckPreview and ExplainFeedbackParts pass onRetry directly to
      // onClick; React therefore supplies a SyntheticEvent as argument one.
      return React.createElement("button", { className: "peer-explain-retry", onClick: api.checkExplain }, "Retry");
    }
    view = await mount(() => React.createElement(Probe));
    await act(async () => { api.setProblem("Compare the line at zero."); api.setText("I wrote x+1."); });
    await act(async () => { await api.checkExplain(); });
    assert.equal(api.retryable, true);
    assert.deepEqual(calls, [false]);
    await view.click(".peer-explain-retry");
    for (let n = 0; n < 10 && calls.length < 2; n++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    assert.deepEqual(calls, [false, true], "a user click must not be mistaken for recovering=true");
  } finally { view?.unmount(); await loaded.close(); }
});
