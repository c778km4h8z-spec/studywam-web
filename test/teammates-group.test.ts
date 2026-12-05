import { indexedDB } from "fake-indexeddb";
import { deleteHistorySession, readAllHistorySessionsRaw, saveHistorySession, updateTeammateClassroom } from "../src/localStudyStorage.ts";
import { beginContribution, observeContribution, stopContribution } from "../src/teammates/classroomRuntime.ts";
import { recoveryMatchesHistory } from "../src/ai/replyRecoveryStorage.ts";
import { teammatesCopy } from "../src/copy/teammates.ts";
import { actorBoundSession } from "../src/auth/actorBoundSession.ts";
import { currentLessonQuote, validClassroom } from "../shared/teammates.ts";
import { emptyClassroom } from "../shared/teammates.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mentionedTeammates, teammateRound } from "../shared/teammateMentions.ts";
import { createStudyJobHandlers } from "../cloudflare/compat/_lib/study-jobs.ts";
import { createAskClaudeHandler } from "../cloudflare/api/ai/study-answer.js";
import { studyJobDatabase } from "./support-study-job-db.ts";
import { createLearningMemoryHandler } from "../cloudflare/api/handlers/learning-memory.ts";
import { createMemoryService } from "../cloudflare/api/memory/service.ts";
import { createPromptMemoryLoader } from "../cloudflare/api/memory/injection.ts";
import { memoryStore } from "./support-memory-store.ts";
import { validateMemoryInput } from "../shared/learningMemory.ts";
const owner = "22222222-2222-4222-8222-222222222222";
const jobId = "11111111-1111-4111-8111-111111111111";
test("Chinese and English mentions select a finite deduplicated ordered round", () => {
  const A = "mate-0000a001", B = "mate-0000a002", C = "mate-0000a003";
  const names = { [A]: "Lin", [B]: "小乔", [C]: "An" } as const;
  const all = [A, B, C] as const;
  assert.deepEqual(teammateRound("@小乔，检查这步。@Lin @小乔", C, all, names), [B, A]);
  assert.deepEqual(teammateRound("请@小乔检查这步", A, all, names), [B]);
  assert.deepEqual(teammateRound("@all help", A, all, names), [A, B, C]);
  assert.deepEqual(teammateRound("@全体，一起看看", A, all, names), [A, B, C]);
  assert.deepEqual(teammateRound("one question", B, all, names), [B]);
  assert.deepEqual(teammateRound("one question", "all", all, names), [A, B, C]);
  assert.deepEqual(teammateRound("@all", "all", [A, C], names), [A, C]);
  assert.deepEqual(teammateRound("@小乔", A, [A, C], names), []);
  assert.deepEqual(mentionedTeammates("@小乔 hi").ids, [], "Without the learner's names nobody is addressed by name");
});
test("email, code, Markdown links, URLs, longer English names and paths never call classmates", () => {
  for (const text of ["person@Lin.test", "abc@Lin", "`@Lin`", "```txt\n@Qiao\n```", "[read](/@An)",
    "https://example.test/@Lin", "example.test/@An", "@Lindsey", "@Lin_notes", "@Lin/path", "@Qiao.ts"]) {
    assert.deepEqual(mentionedTeammates(text, { "mate-0000a001": "Lin", "mate-0000a002": "Qiao", "mate-0000a003": "An" }), { all: false, ids: [] }, text);
  }
});
test("durable queue input pins the classmate identity and rejects same-id role changes", async () => {
  const db = studyJobDatabase();
  const handlers = createStudyJobHandlers({ getClient: () => db.client, requireUser: async () => ({ id: owner }),
    env: { URL: "https://offline.invalid", STUDY_WORKER_SECRET: "offline", STUDY_TIMING_RUNTIME: "cloudflare" },
    getProductMode: async () => "subscriptions", assertModeFeature: async () => {}, assertActive: async () => {},
    fetchImpl: async () => new Response(null, { status: 202 }) } as any);
  const body = { jobId, mode: "chat", subject: "math", durable: true, recoveryProtocol: 1,
    teammate: { version: 1, id: "mate-0000a001" }, messages: [{ role: "user", content: "Original problem and discussion" }] };
  const send = (input: unknown) => handlers.submit({ httpMethod: "POST", body: JSON.stringify(input) });
  assert.equal((await send(body)).statusCode, 202);
  assert.deepEqual(db.rows.get(jobId).request_payload.teammate, body.teammate);
  const changed = await send({ ...body, teammate: { version: 1, id: "mate-0000a002" } });
  assert.equal(changed.statusCode, 409); assert.equal(JSON.parse(changed.body).reason, "study_job_request_mismatch");
  assert.equal((await send(body)).statusCode, 202);
});
test("teammate turns pass the learner's online choice to search, keep thinking off and bound output", async () => {
  const requests: any[] = []; let executions = 0;
  const handler = createAskClaudeHandler({ env: { DEEPSEEK_API_KEY: "offline" }, getClient: () => ({}),
    requireUser: async () => ({ id: owner, user_metadata: {} }), unlimitedMode: true,
    getProductMode: async () => "subscriptions", assertModeFeature: async () => {},
    loadPromptMemories: async () => ({ text: "MEMORY TOOL INSTRUCTIONS", contextText: "User prefers one step", markUsed() {},
      tools: { definitions: [{ type: "function", function: { name: "memory_add", parameters: {} } }], execute: () => { executions++; } } }),
    // The learner let teammates go online (2026-10-17): the request's choice reaches the search loader, which still checks the plan.
    loadSearchTools: async (input: any) => { assert.equal(input.enabled, true); return null; },
    fetchImpl: async (_url: unknown, init: RequestInit) => {
      requests.push(JSON.parse(String(init.body)));
      return Response.json({ choices: [{ message: { content: "Take one small step." }, finish_reason: "stop" }], usage: { prompt_tokens: 20, completion_tokens: 10 } });
    } } as any);
  const response = await handler({ httpMethod: "POST", body: JSON.stringify({ subject: "math", mode: "chat", memoryTools: true,
    webSearch: true, thinking: true, teammate: { version: 1, id: "mate-0000a002" }, messages: [{ role: "user", content: "Check x+2=5" }] }) });
  assert.equal(response.statusCode, 200, String(response.body)); assert.equal(requests.length, 1); assert.equal(executions, 0);
  assert.ok(requests[0].max_tokens <= 2048); assert.deepEqual(requests[0].tools || [], []);
  const system = requests[0].messages[0].content;
  assert.match(system, /You are an AI classmate the learner created/); assert.match(system, /classmate, not their tutor/);
  assert.doesNotMatch(system, /综合学习与交流/, "A teammate turn does not inherit the general assistant's explain-everything defaults"); assert.match(system, /User prefers one step/); assert.doesNotMatch(system, /MEMORY TOOL INSTRUCTIONS/);
});
test("quoted memories validate a bounded non-sensitive user-confirmed snapshot", () => {
  const evidence = [{ type: "conversation", id: "session", messageId: "msg-u", quote: "I prefer one step at a time." }];
  const valid = validateMemoryInput({ content: "I prefer one step at a time.", evidence });
  assert.ok(valid.ok); assert.deepEqual(valid.evidence, evidence);
  for (const bad of [{ ...evidence[0], quote: "x".repeat(201) }, { ...evidence[0], quote: "call me at person@example.test" },
    { ...evidence[0], messageId: undefined }, { ...evidence[0], type: "entry" }]) assert.equal(validateMemoryInput({ content: "Preference", evidence: [bad] }).ok, false);
});
test("memory API preserves quote after a correction, isolates owners, and deletion excludes future injection", async () => {
  const { store } = memoryStore(), service = createMemoryService(store); let actor = owner;
  const env = { LEARNING_MEMORY_ENABLED: "1" };
  const api = createLearningMemoryHandler({ getClient: () => ({}) as any, requireUser: async () => ({ id: actor }) as any,
    access: async () => ({ limit: 50, planKey: "plus", developer: false }), service: () => service });
  const call = async (body: unknown) => (await api(new Request("https://offline.invalid/api/memory", { method: "POST", body: JSON.stringify(body) }), env as any)).json() as Promise<any>;
  const added = await call({ action: "add", content: "I prefer pictures.", evidence: [{ type: "conversation", id: "session", messageId: "msg-u", quote: "I prefer pictures." }] });
  assert.equal(added.memory.source, "user");
  const id = added.memory.id; assert.ok(id);
  await call({ action: "update", id, content: "I prefer a short example first." });
  const listed = await call({ action: "list" }); assert.equal(listed.memories[0].evidence[0].quote, "I prefer pictures.");
  actor = "33333333-3333-4333-8333-333333333333";
  assert.equal((await call({ action: "list" })).memories.length, 0);
  assert.equal((await call({ action: "delete", id })).reason, "not_found");
  actor = owner; assert.equal((await call({ action: "delete", id })).ok, true);
  const loader = createPromptMemoryLoader({ env, store: () => store, access: async () => ({ limit: 50, planKey: "plus", developer: false }), log() {} });
  const afterDelete = await loader({ client: {} as any, userId: owner, mode: "chat", phase: "default", subject: "math" });
  assert.equal(afterDelete?.contextText, ""); assert.deepEqual(afterDelete?.used, []);
  const recreate = await service.add(owner, "ai", { content: "I prefer a short example first." }, 50);
  assert.deepEqual(recreate, { ok: false, reason: "forgotten" });
});

test("rendered sentence quotations stay grounded across common Markdown presentation", () => {
  const messages = [{ id: "msg-a", role: "assistant", displayText: "**Find** the two\ngivens. Read [this step](https://example.invalid)." }];
  assert.deepEqual(currentLessonQuote(messages, { messageId: "msg-a", text: "Find the two givens." }), { messageId: "msg-a", text: "Find the two givens." });
  assert.equal(currentLessonQuote(messages, { messageId: "msg-a", text: "Invented givens" }), undefined);
});

test("a foreign-account backup pending task can be discarded but never re-admitted or cancelled remotely", async () => {
  Object.defineProperty(globalThis, "indexedDB", { value: indexedDB, configurable: true });
  const identity = { ownerId: "foreign-import-new-owner", sessionId: "session-imported" };
  const lesson = [{ id: "msg-user", role: "user", displayText: "Imported problem" }];
  await saveHistorySession({ ownerId: identity.ownerId, id: identity.sessionId, problem: "Imported problem", messages: lesson }, { prune: false });
  const initial = await beginContribution(identity, null, "mate-0000a001", "Help", "Imported problem", lesson);
  const room = (await updateTeammateClassroom(identity.ownerId, identity.sessionId, initial, state => ({ ...state!, revision: state!.revision + 1,
    pending: { ...state!.pending!, actorId: "foreign-import-old-owner" } })))!;
  const originalFetch = globalThis.fetch; let requests = 0;
  globalThis.fetch = async () => { requests++; throw new Error("A foreign task cannot make a request"); };
  try {
    await assert.rejects(observeContribution({ ...identity, room, accessToken: "local-test-token", signal: new AbortController().signal,
      isCurrent: () => true, subject: "math" }), { message: teammatesCopy.foreignPending });
    assert.equal(recoveryMatchesHistory({ ownerId: identity.ownerId, kind: "teammate", studentMessageId: room.pending!.userMessageId,
      replyMessageId: room.pending!.replyMessageId } as any, { teammates: room }), false);
    const discarded = await stopContribution(identity, room, "local-test-token");
    assert.equal(discarded.pending, undefined); assert.equal(discarded.messages.length, 1); assert.equal(requests, 0);
    assert.deepEqual((await readAllHistorySessionsRaw(identity.ownerId))[0].messages, lesson);
  } finally { globalThis.fetch = originalFetch; }
});
test("expired auth refresh retains the shared session-expiry path", async () => {
  const getter = actorBoundSession("owner", (async () => null) as any, () => true)!;
  assert.equal(await getter(), null);
});

test("an old backup cannot recreate a missing paid task after the recovery deadline", async () => {
  Object.defineProperty(globalThis, "indexedDB", { value: indexedDB, configurable: true });
  const identity = { ownerId: "expired-classroom-backup", sessionId: "session-expired-room" };
  const lesson = [{ id: "msg-old", role: "user", displayText: "Old problem" }];
  await saveHistorySession({ ownerId: identity.ownerId, id: identity.sessionId, problem: "Old problem", messages: lesson }, { prune: false });
  const initial = await beginContribution(identity, null, "mate-0000a001", "Continue", "Old problem", lesson);
  const old = (await updateTeammateClassroom(identity.ownerId, identity.sessionId, initial, state => ({ ...state!, revision: state!.revision + 1,
    pending: { ...state!.pending!, at: new Date(Date.now() - 8 * 24 * 60 * 60_000).toISOString() } })))!;
  const originalFetch = globalThis.fetch; let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error("Expired tasks must not make requests"); };
  try {
    await assert.rejects(observeContribution({ ...identity, room: old, accessToken: "local-test", signal: new AbortController().signal, isCurrent: () => true, subject: "math" }));
    assert.equal((await stopContribution(identity, old, "local-test")).pending, undefined); assert.equal(calls, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("offline Stop clears the local pending slot and retains a redacted cancellation outbox", async () => {
  const identity = { ownerId: "offline-classroom-stop", sessionId: "session-offline-stop" };
  const lesson = [{ id: "msg-user", role: "user", displayText: "Original problem" }];
  await saveHistorySession({ ownerId: identity.ownerId, id: identity.sessionId, problem: "Original problem", messages: lesson }, { prune: false });
  const room = await beginContribution(identity, null, "mate-0000a001", "My private question", "Original problem", lesson);
  const nativeFetch = globalThis.fetch; let pending = false;
  globalThis.fetch = async () => { throw new TypeError("offline"); };
  try {
    const next = await stopContribution(identity, room, "local-fixture", undefined, () => true, () => { pending = true; });
    assert.equal(next.pending, undefined); assert.equal(pending, true);
    const { getReplyRecovery } = await import("../src/ai/replyRecoveryStorage.ts");
    const record = await getReplyRecovery(identity.ownerId, room.pending!.generationKey);
    assert.equal(record?.state, "stopped"); assert.deepEqual(record?.body, {}); assert.deepEqual(record?.snapshot, {}); assert.notEqual(record?.cancelAck, true);
  } finally { globalThis.fetch = nativeFetch; }
});
test("classroom erasure removes cached words and rejects late results without touching the main lesson", async () => {
  const { prepareReplyRecovery, getReplyRecovery, storeReplyResponse, redactClassroomRecoveries } = await import("../src/ai/replyRecoveryStorage.ts");
  const identity = { ownerId: "classroom-cache-erasure", sessionId: "session-cache-erasure" };
  const lesson = [{ id: "msg-user", role: "user", displayText: "Keep this original lesson" }];
  await saveHistorySession({ ownerId: identity.ownerId, id: identity.sessionId, problem: "Original problem", messages: lesson }, { prune: false });
  const room = await beginContribution(identity, null, "mate-0000a001", "Erase this private discussion", "Original problem", lesson), p = room.pending!;
  const receipt = await prepareReplyRecovery({ ...identity, kind: "teammate", studentMessageId: p.userMessageId, replyMessageId: p.replyMessageId, snapshot: { private: "discussion snapshot" } }, p.generationKey, "chat", { messages: [{ role: "user", content: p.input }] });
  await storeReplyResponse(identity.ownerId, p.generationKey, { statusCode: 200, body: JSON.stringify({ text: "Private response" }) }, receipt.jobId);
  await prepareReplyRecovery({ ...identity, kind: "reply", studentMessageId: "msg-user", replyMessageId: "msg-main", snapshot: { original: "Keep the teacher" } }, "main-generation", "solve", { messages: lesson });
  await redactClassroomRecoveries(identity.ownerId, identity.sessionId, room.epoch);
  const erased = await getReplyRecovery(identity.ownerId, p.generationKey);
  assert.equal(erased?.redacted, true); assert.deepEqual(erased?.body, {}); assert.equal(erased?.response, undefined); assert.deepEqual(erased?.snapshot, {});
  await assert.rejects(storeReplyResponse(identity.ownerId, p.generationKey, { statusCode: 200, body: "Late private response" }, receipt.jobId), { reason: "study_job_cancelled" });
  assert.deepEqual((await getReplyRecovery(identity.ownerId, "main-generation"))?.snapshot, { original: "Keep the teacher" });
  assert.deepEqual((await readAllHistorySessionsRaw(identity.ownerId))[0].messages, lesson);
});

test("History deletion redacts every teammate epoch and old attempt while preserving cancellation identities", async () => {
  Object.defineProperty(globalThis, "indexedDB", { value: indexedDB, configurable: true });
  const { clearReplyRecoveries, getReplyRecovery, listReplyRecoveries, redactTeammateRecoveriesForSessions, storeReplyResponse } = await import("../src/ai/replyRecoveryStorage.ts");
  const ownerId = "history-redaction-owner", otherOwner = "history-redaction-other", sessionId = "deleted-classroom-session";
  await clearReplyRecoveries(ownerId); await clearReplyRecoveries(otherOwner);
  const makeRecord = (who: string, sid: string, suffix: string, state: "pending" | "complete" | "failed", attempt = 0) => {
    const generationKey = `teammate:${suffix}:reply-${suffix}`, jobId = `job-${suffix}`;
    const id = attempt ? JSON.stringify([who, generationKey, "attempt", jobId]) : JSON.stringify([who, generationKey]);
    const record = { id, ownerId: who, sessionId: sid, studentMessageId: `student-${suffix}`, replyMessageId: `reply-${suffix}`,
      kind: "teammate", version: 1, generationKey, jobId, mode: "chat", createdAt: Date.now(), state,
      body: { privateInput: `private-${suffix}` }, snapshot: { privateSource: `source-${suffix}` },
      ...(state === "pending" ? { cancelAck: false } : { cancelAck: true }),
      ...(state === "complete" || state === "failed" ? { response: { statusCode: state === "complete" ? 200 : 503, body: `private-response-${suffix}` } } : {}),
      ...(state === "failed" ? { failureProof: { jobId, executionStatus: "failed", billingStatus: "settled" } } : {}),
      ...(attempt ? { attempt } : {}),
    } as any;
    return { generationKey, jobId, id, record, stored: attempt ? { id, ownerId: who, recoveryAttempt: 1, record } : record };
  };
  const pending = makeRecord(ownerId, sessionId, "epoch-old-pending", "pending");
  const complete = makeRecord(ownerId, sessionId, "epoch-prior-complete", "complete");
  const failedAttempt = makeRecord(ownerId, sessionId, "epoch-archived-failure", "failed", 1);
  const unrelatedReply = { ...makeRecord(ownerId, sessionId, "ordinary-reply", "complete").record, kind: "reply" };
  const otherSession = makeRecord(ownerId, "kept-session", "kept-epoch", "pending");
  const foreign = makeRecord(otherOwner, sessionId, "foreign-epoch", "pending");
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("studywam-reply-recovery-v1", 1);
    request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
  });
  const putRows = async (rows: unknown[]) => new Promise<void>((resolve, reject) => {
    const tx = db.transaction("pending", "readwrite");
    rows.forEach(row => tx.objectStore("pending").put(row));
    tx.oncomplete = () => resolve(); tx.onerror = tx.onabort = () => reject(tx.error);
  });
  const readRaw = async (id: string) => new Promise<any>((resolve, reject) => {
    const tx = db.transaction("pending", "readonly"), request = tx.objectStore("pending").get(id);
    request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
  });
  try {
    await putRows([pending.stored, complete.stored, failedAttempt.stored, unrelatedReply, otherSession.stored, foreign.stored]);
    await redactTeammateRecoveriesForSessions(ownerId, [sessionId]);
    const erasedPending = await getReplyRecovery(ownerId, pending.generationKey);
    assert.equal(erasedPending?.state, "stopped"); assert.equal(erasedPending?.redacted, true);
    assert.equal(erasedPending?.jobId, pending.jobId); assert.equal(erasedPending?.generationKey, pending.generationKey);
    assert.equal(erasedPending?.cancelAck, false); assert.deepEqual(erasedPending?.body, {}); assert.deepEqual(erasedPending?.snapshot, {});
    await assert.rejects(storeReplyResponse(ownerId, pending.generationKey, { statusCode: 200, body: "late private words" }, pending.jobId), { reason: "study_job_cancelled" });
    const erasedComplete = await getReplyRecovery(ownerId, complete.generationKey);
    assert.equal(erasedComplete?.state, "saved"); assert.equal(erasedComplete?.redacted, true); assert.equal(erasedComplete?.cancelAck, true);
    assert.equal(erasedComplete?.jobId, complete.jobId); assert.equal(erasedComplete?.response, undefined); assert.deepEqual(erasedComplete?.body, {});
    const oldEnvelope = await readRaw(failedAttempt.id);
    assert.equal(oldEnvelope?.recoveryAttempt, 1); assert.equal(oldEnvelope?.record.redacted, true);
    assert.equal(oldEnvelope?.record.state, "failed"); assert.equal(oldEnvelope?.record.cancelAck, true);
    assert.equal(oldEnvelope?.record.response, undefined); assert.deepEqual(oldEnvelope?.record.body, {});
    assert.deepEqual(oldEnvelope?.record.snapshot, {}); assert.ok(oldEnvelope?.record.failureProof);
    assert.deepEqual((await getReplyRecovery(ownerId, JSON.parse(unrelatedReply.id)[1]))?.snapshot, unrelatedReply.snapshot);
    assert.equal((await getReplyRecovery(ownerId, otherSession.generationKey))?.redacted, undefined);
    assert.equal((await getReplyRecovery(otherOwner, foreign.generationKey))?.redacted, undefined);
    await redactTeammateRecoveriesForSessions(ownerId);
    assert.equal((await getReplyRecovery(ownerId, otherSession.generationKey))?.redacted, true, "clear History cleans all remaining teammate parents for this owner");
    assert.ok((await listReplyRecoveries(ownerId)).some(record => record.generationKey === pending.generationKey && record.state === "stopped"), "the durable cancellation identity remains in the outbox");
  } finally { db.close(); }
});
