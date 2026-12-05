import { classroomPendingMatches, validClassroom } from "../../shared/teammates.ts";
import { replyRecoveryCopy } from "../copy/replyRecovery.ts";
import { readAllHistorySessionsRaw, readHistorySessionRaw } from "../localStudyStorage.ts";

export type ReplyRecoveryMode = "solve" | "chat" | "explain";
export type ReplyRecoveryIdentity = {
  ownerId: string;
  sessionId: string;
  studentMessageId: string;
  replyMessageId: string;
  kind: "reply" | "explain-check" | "discovery" | "teammate";
  /** Local canonical input and context. Never contains credentials. */
  snapshot: Record<string, any>;
};
export type ReplyRecoveryRecord = ReplyRecoveryIdentity & {
  version: 1;
  id: string;
  generationKey: string;
  jobId: string;
  mode: ReplyRecoveryMode;
  createdAt: number;
  state: "pending" | "complete" | "failed" | "stopped" | "saved" | "expired";
  /** Immutable original submission, reused after a lost admission response. */
  body: Record<string, unknown>;
  response?: { statusCode: number; body: string };
  cancelAck?: boolean;
  /** Classroom erasure keeps receipt identities but forbids late cached words. */
  redacted?: true;
  /** A local checkpoint stopped before any submission; no server cancellation receipt exists. */
  notAdmitted?: true;
  /** Compatibility with earlier candidate archives; retries now use separate ids. */
  archived?: true;
  attempt?: number;
  retryOfJobId?: string;
  failureProof?: ReplyFailureProof;
};
export type ReplyFailureProof = { jobId: string; executionStatus: "failed"; billingStatus: "settled" | "not_required" | "refunded" };
const DB = "studywam-reply-recovery-v1";
const STORE = "pending";
export const REPLY_RECOVERY_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
const MAX_RECOVERY_AGE = REPLY_RECOVERY_MAX_AGE_MS;
const accountGenerations = new Map<string, number>();
const epochKey = (ownerId: string) => `account-epoch:${ownerId}`;
type AccountEpoch = { id: string; ownerId: "__reply_account_epoch__"; token: string };
// The old client only reads/writes keyFor(owner, generation). Keep that original
// receipt in place: its late put must never target a newer execution's record.
type CurrentAttempt = { id: string; ownerId: "__reply_current_attempt__"; accountOwnerId: string;
  generationKey: string; recordId: string; jobId: string; accountEpoch: string };
// Owner indexing remains intact so a legacy account clear deletes private data.
// Its session/discovery bulk writers cannot match fields inside this envelope.
type AttemptEnvelope = { id: string; ownerId: string; recoveryAttempt: 1; record: ReplyRecoveryRecord };
export const recoveryStorageError = () => Object.assign(new Error(replyRecoveryCopy.storageFailed), { reason: "study_reply_storage_failed" });
export const recoveryStoppedError = () => Object.assign(new Error(replyRecoveryCopy.stopped), { reason: "study_job_cancelled" });
/** A task from an older student turn cannot replace a newer local turn. */
export function recoveryMatchesHistory(record: ReplyRecoveryRecord, session: { messages?: unknown[]; teammates?: unknown }): boolean {
  if (record.kind === "teammate") return classroomPendingMatches(session, record.studentMessageId, record.replyMessageId, record.ownerId);
  const messages = (session.messages || []) as Array<{ id?: string; role?: string }>;
  const student = record.kind === "explain-check" ? messages[0] : [...messages].reverse().find(message => message.role === "user");
  return student?.id === record.studentMessageId;
}
const result = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(recoveryStorageError());
});
async function open(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") throw recoveryStorageError();
  const request = indexedDB.open(DB, 1);
  request.onupgradeneeded = () => {
    const store = request.result.createObjectStore(STORE, { keyPath: "id" });
    store.createIndex("ownerId", "ownerId");
  };
  return result(request);
}
async function transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => Promise<T>): Promise<T> {
  const db = await open();
  const tx = db.transaction(STORE, mode);
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(recoveryStorageError());
  });
  try { const value = await run(tx.objectStore(STORE)); await done; return value; }
  catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
  finally { db.close(); }
}
const keyFor = (ownerId: string, generationKey: string) => JSON.stringify([ownerId, generationKey]);
const currentKeyFor = (ownerId: string, generationKey: string) => JSON.stringify([ownerId, generationKey, "current-attempt"]);
function unwrapRecord(value: ReplyRecoveryRecord | AttemptEnvelope | undefined): ReplyRecoveryRecord | undefined {
  if (!value) return;
  if ("recoveryAttempt" in value) return value.recoveryAttempt === 1 && value.record.id === value.id
    && value.record.ownerId === value.ownerId ? value.record : undefined;
  return value;
}
function putRecord(store: IDBObjectStore, record: ReplyRecoveryRecord) {
  store.put((record.attempt || 0) > 0
    ? { id: record.id, ownerId: record.ownerId, recoveryAttempt: 1, record } satisfies AttemptEnvelope : record);
}
async function ownerRecords(store: IDBObjectStore, ownerId: string): Promise<ReplyRecoveryRecord[]> {
  const values: Array<ReplyRecoveryRecord | AttemptEnvelope> = await result(store.index("ownerId").getAll(ownerId));
  return values.map(unwrapRecord).filter((record): record is ReplyRecoveryRecord => Boolean(record));
}
async function currentRecord(store: IDBObjectStore, ownerId: string, generationKey: string): Promise<ReplyRecoveryRecord | undefined> {
  const alias: CurrentAttempt | undefined = await result(store.get(currentKeyFor(ownerId, generationKey)));
  const epoch: AccountEpoch | undefined = alias ? await result(store.get(epochKey(ownerId))) : undefined;
  const record = unwrapRecord(await result(store.get(alias?.recordId || keyFor(ownerId, generationKey))));
  if (alias && (alias.ownerId !== "__reply_current_attempt__" || alias.accountOwnerId !== ownerId
    || alias.generationKey !== generationKey || alias.accountEpoch !== epoch?.token || record?.jobId !== alias.jobId)) return;
  return record?.ownerId === ownerId && record.generationKey === generationKey ? record : undefined;
}
async function currentOwnerRecords(store: IDBObjectStore, ownerId: string, records: ReplyRecoveryRecord[]): Promise<ReplyRecoveryRecord[]> {
  const current = await Promise.all([...new Set(records.map(record => record.generationKey))]
    .map(generationKey => currentRecord(store, ownerId, generationKey)));
  return current.filter((record): record is ReplyRecoveryRecord => Boolean(record));
}

export async function replyJobIdentity(ownerId: string, generationKey: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([ownerId, "generation", generationKey])));
  const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${((parseInt(hex[16], 16) & 3) | 8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
export async function getReplyRecovery(ownerId: string, generationKey: string): Promise<ReplyRecoveryRecord | undefined> {
  return transaction("readonly", store => currentRecord(store, ownerId, generationKey));
}
/** History incomplete is not permission to regenerate an explicitly stopped
 * execution. Exact identities also distinguish another turn in the same session. */
export async function findStoppedReplyRecovery(ownerId: string, mode: ReplyRecoveryMode, sessionId: string, studentMessageId: string, replyMessageId: string): Promise<ReplyRecoveryRecord | undefined> {
  if (!ownerId || !sessionId || !studentMessageId || !replyMessageId) return;
  return transaction("readonly", async store => {
    const records = await currentOwnerRecords(store, ownerId, await ownerRecords(store, ownerId));
    return records.find(record => record.state === "stopped" && record.mode === mode && record.sessionId === sessionId
      && record.studentMessageId === studentMessageId && record.replyMessageId === replyMessageId);
  });
}
/** Only the caller still awaiting its first canonical save can prove this.
 * The separate identity cannot replace an admitted/unknown task's receipt. */
export async function stopUnadmittedReplyRecovery(identity: ReplyRecoveryIdentity, mode: ReplyRecoveryMode, isCurrent: () => boolean, canonicalSaved: Promise<unknown>): Promise<ReplyRecoveryRecord[]> {
  if (!identity.ownerId || !identity.sessionId || !identity.studentMessageId || !identity.replyMessageId) throw recoveryStorageError();
  const localGeneration = accountGenerations.get(identity.ownerId) || 0;
  const epoch = await transaction("readwrite", async store => {
    if (!isCurrent() || localGeneration !== (accountGenerations.get(identity.ownerId) || 0)) return;
    let current: AccountEpoch | undefined = await result(store.get(epochKey(identity.ownerId)));
    if (!current) { current = { id: epochKey(identity.ownerId), ownerId: "__reply_account_epoch__", token: crypto.randomUUID() }; store.put(current); }
    return current.token;
  });
  await canonicalSaved;
  if (!epoch || !isCurrent() || localGeneration !== (accountGenerations.get(identity.ownerId) || 0)) return [];
  const history = await readAllHistorySessionsRaw(identity.ownerId);
  const session = history.find(session => session.id === identity.sessionId);
  if (!session?.messages?.some(message => message.id === identity.studentMessageId && message.role === "user")
    || !session.messages.some(message => message.id === identity.replyMessageId && message.role === "assistant")) return [];
  const generationKey = `${identity.studentMessageId}:local-unadmitted:${identity.replyMessageId}`;
  const jobId = await replyJobIdentity(identity.ownerId, generationKey);
  if (!isCurrent() || localGeneration !== (accountGenerations.get(identity.ownerId) || 0)) return [];
  return transaction("readwrite", async store => {
    const currentEpoch: AccountEpoch | undefined = await result(store.get(epochKey(identity.ownerId)));
    if (currentEpoch?.token !== epoch || !isCurrent() || localGeneration !== (accountGenerations.get(identity.ownerId) || 0)) return [];
    const matches = (await currentOwnerRecords(store, identity.ownerId, await ownerRecords(store, identity.ownerId)))
      .filter(record => record.mode === mode && record.sessionId === identity.sessionId
        && record.studentMessageId === identity.studentMessageId && record.replyMessageId === identity.replyMessageId);
    // A retry may be awaiting a new checkpoint for an already admitted task.
    // Return its original identities for real cancellation; never call it local.
    if (matches.length) return matches;
    const existing = await currentRecord(store, identity.ownerId, generationKey);
    if (existing || !isCurrent() || localGeneration !== (accountGenerations.get(identity.ownerId) || 0)) return [];
    const record: ReplyRecoveryRecord = { ...identity, version: 1, id: keyFor(identity.ownerId, generationKey), generationKey, jobId,
      mode, createdAt: Date.now(), state: "stopped", notAdmitted: true, snapshot: {}, body: {} };
    putRecord(store, record); return [record];
  });
}
/** onCreated proves only this invocation inserted the record. Existing pending
 * records may already be admitted remotely, including after a lost response. */
export async function prepareReplyRecovery(identity: ReplyRecoveryIdentity, generationKey: string, mode: ReplyRecoveryMode, body: Record<string, unknown>, onCreated?: () => void): Promise<ReplyRecoveryRecord> {
  if (!identity.ownerId || !identity.sessionId || !identity.studentMessageId || !identity.replyMessageId || !generationKey) throw recoveryStorageError();
  const localGeneration = accountGenerations.get(identity.ownerId) || 0;
  const epoch = await transaction("readwrite", async store => {
    let current: AccountEpoch | undefined = await result(store.get(epochKey(identity.ownerId)));
    if (!current) { current = { id: epochKey(identity.ownerId), ownerId: "__reply_account_epoch__", token: crypto.randomUUID() }; store.put(current); }
    return current.token;
  });
  const jobId = await replyJobIdentity(identity.ownerId, generationKey);
  const historySession = await readHistorySessionRaw(identity.ownerId, identity.sessionId);
  if (!historySession || localGeneration !== (accountGenerations.get(identity.ownerId) || 0)) throw recoveryStoppedError();
  const prepared = await transaction("readwrite", async store => {
    const currentEpoch: AccountEpoch | undefined = await result(store.get(epochKey(identity.ownerId)));
    if (currentEpoch?.token !== epoch || localGeneration !== (accountGenerations.get(identity.ownerId) || 0)) throw recoveryStoppedError();
    const id = keyFor(identity.ownerId, generationKey);
    const existing = await currentRecord(store, identity.ownerId, generationKey);
    // First admission wins even when another tab changes its local annotations.
    if (existing) return { record: existing, created: false };
    // An old tab can erase owner-indexed records without understanding aliases.
    // Do not reconstruct an uncertain execution from its orphaned pointer.
    const alias: CurrentAttempt | undefined = await result(store.get(currentKeyFor(identity.ownerId, generationKey)));
    if (alias?.accountEpoch === currentEpoch?.token) throw recoveryStoppedError();
    if (alias) store.delete(alias.id); // A legacy account clear also changes the epoch.
    const record: ReplyRecoveryRecord = { ...identity, version: 1, id, generationKey, jobId, mode,
      createdAt: Date.now(), state: "pending", body: { ...body, durable: true, recoveryProtocol: 1, jobId } };
    putRecord(store, record);
    return { record, created: true };
  });
  const recovery = prepared.record;
  // The history read above and this recovery-store transaction use different
  // databases. Recheck after committing so a delete/epoch rotation between
  // those operations cannot leave private teammate words in the recovery DB.
  // Keep the history read outside the recovery transaction to avoid a cross-DB
  // transaction wait; redact only this exact execution if it is no longer the
  // parent session's active pending contribution.
  if (identity.kind === "teammate") {
    const parent = await readHistorySessionRaw(identity.ownerId, identity.sessionId);
    if (recovery.kind !== "teammate" || !parent || !recoveryMatchesHistory(recovery, parent)) {
      await redactTeammateRecoveryGeneration(identity.ownerId, generationKey, recovery.jobId);
      throw recoveryStoppedError();
    }
  }
  if (prepared.created) onCreated?.();
  return recovery;
}
export async function listReplyRecoveries(ownerId: string, mode?: ReplyRecoveryMode): Promise<ReplyRecoveryRecord[]> {
  if (!ownerId) return [];
  const records: ReplyRecoveryRecord[] = await transaction("readwrite", async store => {
    const records = await ownerRecords(store, ownerId);
    for (const record of records) if (Date.now() - record.createdAt > MAX_RECOVERY_AGE) putRecord(store, { ...record, state: record.state === "stopped" ? "stopped" : "expired", body: {}, snapshot: {}, response: undefined });
    return currentOwnerRecords(store, ownerId, records);
  });
  return records.filter(record => !record.archived && (!mode || record.mode === mode) && Date.now() - record.createdAt <= MAX_RECOVERY_AGE)
    .sort((a, b) => b.createdAt - a.createdAt);
}
export async function storeReplyResponse(ownerId: string, generationKey: string, response: NonNullable<ReplyRecoveryRecord["response"]>, expectedJobId?: string, failureProof?: ReplyFailureProof) {
  return transaction("readwrite", async store => {
    const current = await currentRecord(store, ownerId, generationKey);
    if (!current || current.state === "stopped" || current.redacted) throw recoveryStoppedError();
    // Old clients can still finish their original attempt. After a rotation,
    // every response must prove the precise job it observed before its await.
    if ((expectedJobId !== undefined || (current.attempt || 0) > 0) && current.jobId !== expectedJobId) throw recoveryAttemptChangedError();
    const proof = failureProof?.jobId === current.jobId && failureProof.executionStatus === "failed"
      && ["settled", "not_required", "refunded"].includes(failureProof.billingStatus) ? failureProof : undefined;
    const next = { ...current, response, state: response.statusCode === 200 ? "complete" as const : "failed" as const, failureProof: proof };
    putRecord(store, next); return next;
  });
}
export const recoveryAttemptChangedError = () => Object.assign(new Error(replyRecoveryCopy.pending), { reason: "study_reply_attempt_changed" });
const FAILED_REPLY_RETRY_REASONS = new Set(["network_error", "ai_provider_error", "provider_bad_response", "provider_response_invalid",
  "provider_request_failed", "provider_context_overflow", "empty_ai_response", "ai_output_truncated", "ai_output_invalid",
  "ai_provider_timeout", "sync_budget_exhausted", "stream_failed", "study_stream_timeout", "stream_malformed", "stream_incomplete",
  "auth_service_unavailable", "usage_service_error", "internal_error"]);
/** Unknown execution/settlement, Stop and expiry are never regeneration consent. */
export function hasRetryableFailedReply(record: ReplyRecoveryRecord): boolean {
  if (record.state !== "failed" || !record.response || record.response.statusCode < 400 || !Object.keys(record.body).length
    || Date.now() - record.createdAt > MAX_RECOVERY_AGE) return false;
  try {
    const data = JSON.parse(record.response.body);
    return Boolean(data && typeof data === "object" && !Array.isArray(data) && FAILED_REPLY_RETRY_REASONS.has(data.reason));
  } catch { return false; }
}
export function canRetryFailedReply(record: ReplyRecoveryRecord): boolean {
  return hasRetryableFailedReply(record) && record.failureProof?.jobId === record.jobId
    && record.failureProof.executionStatus === "failed" && ["settled", "not_required", "refunded"].includes(record.failureProof.billingStatus);
}
/** Explicit, confirmed regeneration only. One IDB transaction serializes tabs;
 * a separate alias changes while every original task/receipt stays at its id. */
export async function retryFailedReplyRecovery(ownerId: string, generationKey: string, expectedFailedJobId: string): Promise<ReplyRecoveryRecord> {
  const localGeneration = accountGenerations.get(ownerId) || 0;
  const before = await transaction("readonly", async store => ({
    record: await currentRecord(store, ownerId, generationKey),
    epoch: await result(store.get(epochKey(ownerId))) as AccountEpoch | undefined,
  }));
  if (!before.record || !before.epoch) throw recoveryStoppedError();
  const history = await readAllHistorySessionsRaw(ownerId);
  const session = history.find(session => session.id === before.record!.sessionId);
  if (!session) throw Object.assign(new Error(replyRecoveryCopy.stopped), { reason: "history_deleted" });
  if (!recoveryMatchesHistory(before.record, session)) throw recoveryStoppedError();
  const jobId = crypto.randomUUID();
  return transaction("readwrite", async store => {
    const epoch: AccountEpoch | undefined = await result(store.get(epochKey(ownerId)));
    const current = await currentRecord(store, ownerId, generationKey);
    if (!current || epoch?.token !== before.epoch!.token || localGeneration !== (accountGenerations.get(ownerId) || 0)) throw recoveryStoppedError();
    if (current.jobId !== expectedFailedJobId) {
      if (current.retryOfJobId === expectedFailedJobId && !["stopped", "expired"].includes(current.state)) return current;
      throw recoveryAttemptChangedError();
    }
    if (!canRetryFailedReply(current)) throw recoveryStoppedError();
    const next: ReplyRecoveryRecord = { ...current, id: JSON.stringify([ownerId, generationKey, "attempt", jobId]),
      jobId, retryOfJobId: current.jobId, attempt: (current.attempt || 0) + 1,
      createdAt: Date.now(), state: "pending", body: { ...current.body, jobId }, response: undefined, cancelAck: undefined, failureProof: undefined };
    putRecord(store, next);
    store.put({ id: currentKeyFor(ownerId, generationKey), ownerId: "__reply_current_attempt__", accountOwnerId: ownerId,
      generationKey, recordId: next.id, jobId, accountEpoch: epoch!.token } satisfies CurrentAttempt);
    return next;
  });
}
/** Stop is a durable tombstone; returning to the foreground never clears it. */
export async function stopReplyRecovery(ownerId: string, generationKey: string, candidate?: { sessionId: string; studentMessageId: string; replyMessageId: string; mode: ReplyRecoveryMode }, expectedJobId?: string): Promise<ReplyRecoveryRecord | undefined> {
  const jobId = candidate ? await replyJobIdentity(ownerId, generationKey) : undefined;
  return transaction("readwrite", async store => {
    const current = await currentRecord(store, ownerId, generationKey);
    if (expectedJobId !== undefined && current?.jobId !== expectedJobId) return;
    if (!current && !candidate) return;
    if (!current && await result(store.get(currentKeyFor(ownerId, generationKey)))) return;
    const base: ReplyRecoveryRecord = current || { ...candidate!, ownerId, id: keyFor(ownerId, generationKey), generationKey,
      jobId: jobId!, version: 1, createdAt: Date.now(), state: "stopped", kind: "reply", snapshot: {}, body: {} };
    const next = { ...base, state: "stopped" as const, response: undefined, body: {}, snapshot: {}, cancelAck: base.cancelAck === true };
    putRecord(store, next); return next;
  });
}
/** Retire only confirmed saves. Retaining the immutable receipt prevents a later
 * retry of the same student message from starting another paid generation. */
export async function finishReplyRecovery(ownerId: string, generationKey: string, expectedJobId?: string) {
  return transaction("readwrite", async store => {
    const current = await currentRecord(store, ownerId, generationKey);
    if (current?.state === "complete" && (current.jobId === expectedJobId || expectedJobId === undefined && !(current.attempt || 0)))
      putRecord(store, { ...current, state: "saved", snapshot: {}, body: {}, response: undefined });
  });
}
export async function finishSessionReplyRecoveries(ownerId: string, sessionId: string, replyMessageId: string, expectedJobIds?: ReadonlySet<string>) {
  return transaction("readwrite", async store => {
    const all = await ownerRecords(store, ownerId);
    for (const record of await currentOwnerRecords(store, ownerId, all)) if (record.sessionId === sessionId
      && record.replyMessageId === replyMessageId && record.state === "complete"
      && (expectedJobIds?.has(record.jobId) || !expectedJobIds && !(record.attempt || 0)))
      putRecord(store, { ...record, state: "saved", snapshot: {}, body: {}, response: undefined });
  });
}
export async function forgetSessionReplyRecoveries(ownerId: string, sessionId: string) {
  return transaction("readwrite", async store => {
    const all = await ownerRecords(store, ownerId);
    for (const record of all) if (record.sessionId === sessionId) putRecord(store, { ...record, state: "stopped", snapshot: {}, body: {}, response: undefined, cancelAck: record.cancelAck === true });
  });
}

function redactedTeammateRecovery(record: ReplyRecoveryRecord): ReplyRecoveryRecord {
  return { ...record, body: {}, snapshot: {}, response: undefined, redacted: true,
    state: record.state === "pending" ? "stopped" : record.state === "complete" ? "saved" : record.state };
}

/** Remove private teammate words while retaining the owner-scoped receipt and
 * cancellation identity. Omitted sessionIds means all History parents for the
 * owner; the caller must invoke this only after the matching History deletion. */
export async function redactTeammateRecoveriesForSessions(ownerId: string, sessionIds?: readonly string[]): Promise<void> {
  if (!ownerId) return;
  const selected = sessionIds === undefined ? undefined : new Set(sessionIds.filter(id => typeof id === "string" && id));
  if (selected && !selected.size) return;
  await transaction("readwrite", async store => {
    for (const record of await ownerRecords(store, ownerId)) {
      if (record.kind !== "teammate" || selected && !selected.has(record.sessionId)) continue;
      putRecord(store, redactedTeammateRecovery(record));
    }
  });
}

/** A post-prepare parent mismatch affects only this exact execution. This
 * preserves any newer classroom epoch that may already reuse the stable id. */
async function redactTeammateRecoveryGeneration(ownerId: string, generationKey: string, expectedJobId: string): Promise<void> {
  await transaction("readwrite", async store => {
    const record = await currentRecord(store, ownerId, generationKey);
    if (!record || record.kind !== "teammate" || record.jobId !== expectedJobId) return;
    putRecord(store, redactedTeammateRecovery(record));
  });
}
export async function clearReplyRecoveries(ownerId: string) {
  accountGenerations.set(ownerId, (accountGenerations.get(ownerId) || 0) + 1);
  return transaction("readwrite", async store => {
    store.put({ id: epochKey(ownerId), ownerId: "__reply_account_epoch__", token: crypto.randomUUID() } satisfies AccountEpoch);
    const all: ReplyRecoveryRecord[] = await result(store.index("ownerId").getAll(ownerId));
    for (const record of all) store.delete(record.id);
    const aliases: CurrentAttempt[] = await result(store.getAll());
    for (const alias of aliases) if (alias.ownerId === "__reply_current_attempt__" && alias.accountOwnerId === ownerId) store.delete(alias.id);
  });
}
export async function stopSessionReplyRecoveries(ownerId: string, sessionId: string, replyMessageId: string) {
  return transaction("readwrite", async store => {
    const all = await ownerRecords(store, ownerId);
    for (const record of all) if (record.sessionId === sessionId && record.replyMessageId === replyMessageId) putRecord(store, { ...record, state: "stopped", response: undefined, body: {}, snapshot: {}, cancelAck: record.cancelAck === true });
  });
}
export async function acknowledgeReplyCancellation(ownerId: string, generationKey: string, expectedJobId?: string) {
  return transaction("readwrite", async store => {
    const current = await currentRecord(store, ownerId, generationKey);
    if (current?.state === "stopped" && (expectedJobId === undefined && !(current.attempt || 0) || current.jobId === expectedJobId)) putRecord(store, { ...current, cancelAck: true });
  });
}
export async function finishDiscoveryRecoveries(ownerId: string) {
  return transaction("readwrite", async store => {
    const all = await ownerRecords(store, ownerId);
    for (const record of await currentOwnerRecords(store, ownerId, all)) if (record.kind === "discovery" && record.state === "complete") putRecord(store, { ...record, state: "saved", snapshot: {}, body: {}, response: undefined });
  });
}
export async function saveDiscoveryQueue(ownerId: string, queue: { selectedIds: string[]; doneIds: string[] }) {
  return transaction("readwrite", async store => {
    const all = await ownerRecords(store, ownerId);
    for (const record of await currentOwnerRecords(store, ownerId, all)) if (record.kind === "discovery" && record.state === "complete") putRecord(store, { ...record, snapshot: { ...record.snapshot, queue } });
  });
}

/** Erasing a classroom removes all cached words, including archived failed
 * attempts, while preserving execution identities and cancellation tombstones. */
export async function redactClassroomRecoveries(ownerId: string, sessionId: string, epoch: string): Promise<void> {
  await transaction("readwrite", async store => {
    for (const raw of await ownerRecords(store, ownerId)) {
      const record = unwrapRecord(raw);
      if (!record || record.kind !== "teammate" || record.sessionId !== sessionId
        || !record.generationKey.startsWith("teammate:") || !record.generationKey.split(":").includes(epoch)) continue;
      putRecord(store, redactedTeammateRecovery(record));
    }
  });
}

/** A deleted parent or erased/replaced classroom must not retain private receipt
 * words. Called by the existing foreground cancellation sweep, never by a timer. */
export async function redactOrphanedClassroomRecoveries(ownerId: string, records: readonly ReplyRecoveryRecord[]): Promise<boolean> {
  if (!records.some(record => record.kind === "teammate" && !record.redacted)) return false;
  const history = await readAllHistorySessionsRaw(ownerId);
  const orphans = new Set(records.filter(record => {
    if (record.kind !== "teammate" || record.redacted) return false;
    const parent = history.find(session => session.id === record.sessionId);
    if (!parent) return true;
    if (parent.summaryOnly) return false;
    return parent.teammates === null || validClassroom(parent.teammates)
      && !record.generationKey.split(":").includes(parent.teammates.epoch);
  }).map(record => record.generationKey));
  if (!orphans.size) return false;
  await transaction("readwrite", async store => {
    for (const raw of await ownerRecords(store, ownerId)) {
      const record = unwrapRecord(raw);
      if (!record || record.kind !== "teammate" || !orphans.has(record.generationKey)) continue;
      putRecord(store, redactedTeammateRecovery(record));
    }
  });
  return true;
}
