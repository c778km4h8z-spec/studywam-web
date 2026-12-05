import { conversationHistorySummary, HISTORY_BODY_CACHE_LIMIT } from "../shared/conversationSummary.ts";
import { isTeammateConversationSession } from "../shared/teammateRoster.ts";
import { deleteOwnerTeammateImages, deleteTeammateImages } from "./teammates/teammateImages.ts";
import { preserveClassroom, validClassroom, type TeammateClassroom } from "../shared/teammates.ts";
import { storageCopy } from "./copy/storage.ts";
import { cleanHistorySessionText } from "./history/historyText.ts";
import { preserveNotebookStudyPlacement, type NotebookStudyMode } from "../shared/notebookStudy.ts";
const DB_NAME = "study-wam-local";
const DB_VERSION = 3;
const IMAGE_STORE = "wrong-book-images";
const SESSION_STORE = "study-sessions";
const BATCH_CHECK_SOURCE_STORE = "batch-check-sources";
// Reuse the existing v3 metadata store: old cached clients explicitly open v3.
// A separate namespace/owner prevents their batch cleanup from removing fences.
const HISTORY_WRITE_STORE = BATCH_CHECK_SOURCE_STORE;
const BATCH_CHECK_SOURCE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const STORAGE_KEY_SEPARATOR = ":";

export const LOCAL_HISTORY_LIMIT = HISTORY_BODY_CACHE_LIMIT;
export const LOCAL_IMAGE_LIMIT_BYTES = 100 * 1024 * 1024;

export class LocalStudyStorageError extends Error {
  code: string;

  constructor(message: string, code: string = "storage_error") {
    super(message);
    this.name = "LocalStudyStorageError";
    this.code = code;
  }
}

// 一条会话消息：只把存储层按名读取的字段标出来。
interface SessionMessage {
  imageIds?: string[];
  [key: string]: unknown;
}

// IndexedDB 里的一条本地学习记录。它由旧版本数据、网络备份和当前写入共同塑造，
// 字段非常自由；这里只声明代码按名读写的公共部分，其余通过索引签名原样透传，
// 不在类型层做形状校验（保持迁移前的动态行为，避免为了类型而改运行时逻辑）。
// blob/createdAt 允许 null：旧版数据里的图片记录可能缺这两个字段。
export interface StudyRecord {
  notebookId?: string | null;
  studyMode?: NotebookStudyMode | null;
  id?: string;
  localId?: string;
  ownerId?: string | null;
  updatedAt?: string;
  createdAt?: string | number | null;
  size?: number;
  blob?: Blob | null;
  summaryOnly?: boolean;
  cloudCanonical?: boolean;
  messages?: SessionMessage[];
  [key: string]: unknown;
}

/** Internal write order. These values never become conversation fields/hashes. */
export interface HistoryWriteTicket {
  ownerId: string;
  sessionId: string;
  version: number;
  token: string;
}
export interface HistoryMetadataPatch {
  title?: string;
  wrongBookEntryId?: string;
}
interface HistoryWriteFence {
  id: string;
  ownerId: string;
  accountId: string;
  kind: "history_write_fence";
  createdAt: number;
  version: number;
  token: string;
  deleted: boolean;
  cloudDeletePending?: boolean;
  reserved?: boolean;
  // User edits belong to the stored history, rather than an older reply snapshot.
  metadata?: HistoryMetadataPatch;
}

// getAll 读出的记录一定带有主键（object store 的 keyPath），把 id 收窄成 string，
// 让 delete/比较的调用不用再处理 undefined。
type StoredRecord = StudyRecord & { id: string };

// 调用方传进来的图片：错题图片必须有 Blob，文字部分可选。
interface ImageInput {
  id?: string | null | undefined;
  blob: Blob;
  createdAt?: string | number | null;
  mediaType?: string | null;
}

// 透传给外部的记录：输入是 null/undefined 时返回 null；从库里读出的记录带主键，
// 透传时保留这个信息，调用方不用再处理 id 可能不存在的情况。
type PublicRecord<R> =
  R extends null | undefined ? null :
  R extends StoredRecord ? StoredRecord :
  StudyRecord;

// 暂存的批量检查原始题面。
export interface BatchCheckSource {
  id: string;
  ownerId: string;
  jobId: string;
  text: string;
  images: Array<{ blob: Blob; mediaType: string }>;
  createdAt: number;
}

// 合并备份后的可观测结果。
export interface MergeResult {
  historyAdded: number;
  historyUpdated: number;
  historyDeleted: StudyRecord[];
  imagesAdded: number;
}

export interface StorageStats {
  imageBytes: number;
  imageCount: number;
  historyBytes: number;
  historyCount: number;
  limitBytes: number;
}

// 归一化 ownerId/记录编号：来源是 React state 或网络数据，什么都可能传进来，
// 这里统一转成字符串并校验非空（和迁移前的运行时行为一致）。
function normalizeOwnerId(ownerId: unknown): string {
  const value = String(ownerId || "").trim();
  if (!value) {
    throw new LocalStudyStorageError(storageCopy.ownerRequired, "owner_required");
  }
  return value;
}

function optionalOwnerId(ownerId: unknown): string | null {
  const value = String(ownerId || "").trim();
  return value || null;
}

function normalizeRecordId(id: unknown): string {
  const value = String(id || "").trim();
  if (!value) {
    throw new LocalStudyStorageError(storageCopy.recordIdRequired, "record_id_required");
  }
  return value;
}

function scopedStorageKey(kind: string, ownerId: unknown, localId: unknown): string {
  return [kind, encodeURIComponent(normalizeOwnerId(ownerId)), encodeURIComponent(normalizeRecordId(localId))]
    .join(STORAGE_KEY_SEPARATOR);
}

function publicRecordId(record: StudyRecord | null | undefined): string {
  return String(record?.localId || record?.id || "");
}

function toPublicImage<R extends StudyRecord | null | undefined>(record: R): PublicRecord<R> {
  if (!record) return null as unknown as PublicRecord<R>;
  const { localId: _localId, ...publicImage } = record;
  return { ...publicImage, id: publicRecordId(record) } as unknown as PublicRecord<R>;
}

function toPublicSession<R extends StudyRecord | null | undefined>(record: R): PublicRecord<R> {
  if (!record) return null as unknown as PublicRecord<R>;
  const { localId: _localId, ...publicSession } = record;
  return { ...publicSession, id: publicRecordId(record) } as unknown as PublicRecord<R>;
}

function storedSession(
  session: StudyRecord | null | undefined,
  ownerId: string | null | undefined = session?.ownerId,
): StoredRecord {
  const owner = normalizeOwnerId(ownerId);
  const localId = normalizeRecordId(session?.localId || session?.id);
  return {
    ...session,
    id: scopedStorageKey("session", owner, localId),
    localId,
    ownerId: owner,
  };
}

function storedImage({
  ownerId,
  id,
  blob,
  size,
  createdAt,
}: {
  ownerId: unknown;
  id: unknown;
  blob?: Blob | null;
  size?: number | null;
  createdAt?: string | number | null;
}): StoredRecord {
  const owner = normalizeOwnerId(ownerId);
  const localId = normalizeRecordId(id);
  return {
    id: scopedStorageKey("image", owner, localId),
    localId,
    ownerId: owner,
    blob,
    size: size ?? blob?.size ?? 0,
    createdAt,
  };
}

function isOwnedRecord(record: StudyRecord | null | undefined, ownerId: string): boolean {
  return String(record?.ownerId || "") === ownerId;
}

function requireIndexedDb(): void {
  if (typeof indexedDB === "undefined") {
    throw new LocalStudyStorageError(storageCopy.imagesUnsupported, "unsupported");
  }
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB request failed"));
  });
}

function transactionComplete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("IndexedDB transaction failed"));
    transaction.onabort = () => reject(transaction.error || new Error("IndexedDB transaction aborted"));
  });
}

let databasePromise: Promise<IDBDatabase> | undefined;
let scopedRecordsPromise: Promise<void> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  requireIndexedDb();
  if (databasePromise) return databasePromise;

  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(IMAGE_STORE)) {
        const images = database.createObjectStore(IMAGE_STORE, { keyPath: "id" });
        images.createIndex("createdAt", "createdAt");
        images.createIndex("ownerId", "ownerId");
      } else {
        // upgradeneeded 里 request.transaction 一定存在，断言给类型看，不改运行时。
        const images = (request.transaction as IDBTransaction).objectStore(IMAGE_STORE);
        if (!images.indexNames.contains("ownerId")) images.createIndex("ownerId", "ownerId");
      }
      if (!database.objectStoreNames.contains(SESSION_STORE)) {
        const sessions = database.createObjectStore(SESSION_STORE, { keyPath: "id" });
        sessions.createIndex("updatedAt", "updatedAt");
        sessions.createIndex("ownerId", "ownerId");
      } else {
        const sessions = (request.transaction as IDBTransaction).objectStore(SESSION_STORE);
        if (!sessions.indexNames.contains("ownerId")) sessions.createIndex("ownerId", "ownerId");
      }
      if (!database.objectStoreNames.contains(BATCH_CHECK_SOURCE_STORE)) {
        const sources = database.createObjectStore(BATCH_CHECK_SOURCE_STORE, { keyPath: "id" });
        sources.createIndex("ownerId", "ownerId");
        sources.createIndex("createdAt", "createdAt");
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      databasePromise = undefined;
      reject(request.error || new Error("IndexedDB open failed"));
    };
    request.onblocked = () => {
      databasePromise = undefined;
      reject(new LocalStudyStorageError(storageCopy.imagesBlocked, "blocked"));
    };
  });

  return databasePromise;
}

function readStore(database: IDBDatabase, storeName: string): Promise<StoredRecord[]> {
  const transaction = database.transaction(storeName, "readonly");
  return requestResult(transaction.objectStore(storeName).getAll());
}

function timestampForRecord(record: StudyRecord | null | undefined): string {
  return String(record?.updatedAt || record?.createdAt || "");
}

function canonicalSessionRecord(record: StoredRecord): StoredRecord | null {
  const ownerId = optionalOwnerId(record?.ownerId);
  const localId = publicRecordId(record);
  if (!ownerId || !localId) return null;
  return storedSession({ ...record, id: localId }, ownerId);
}

function canonicalImageRecord(record: StoredRecord): StoredRecord | null {
  const ownerId = optionalOwnerId(record?.ownerId);
  const localId = publicRecordId(record);
  if (!ownerId || !localId) return null;
  return storedImage({
    ownerId,
    id: localId,
    blob: record.blob,
    size: record.size,
    createdAt: record.createdAt,
  });
}

function chooseNewestRecord(current: StoredRecord | null | undefined, candidate: StoredRecord): StoredRecord {
  if (!current) return candidate;
  return timestampForRecord(candidate) > timestampForRecord(current) ? candidate : current;
}

function isPlainRecord(value: unknown): boolean {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function fillMissingRecordFields(current: unknown, imported: unknown): unknown {
  if (!isPlainRecord(current) || !isPlainRecord(imported)) return current;
  let result = current as Record<string, unknown>;
  const currentRecord = current as Record<string, unknown>;
  Object.entries(imported as Record<string, unknown>).forEach(([key, value]) => {
    if (Object.prototype.hasOwnProperty.call(currentRecord, key)) {
      if (isPlainRecord(currentRecord[key]) && isPlainRecord(value)) {
        const nested = fillMissingRecordFields(currentRecord[key], value);
        if (nested !== currentRecord[key]) {
          if (result === currentRecord) result = { ...currentRecord };
          result[key] = nested;
        }
      }
      return;
    }
    if (result === currentRecord) result = { ...currentRecord };
    result[key] = Array.isArray(value)
      ? [...value]
      : isPlainRecord(value)
        ? fillMissingRecordFields({}, value)
        : value;
  });
  return result;
}

/**
 * Records written by versions before account namespacing have a plain `id`.
 * Records written by the first namespaced version have an owner but still use
 * that plain key. Move both forms to composite keys once, while leaving truly
 * legacy records without an owner untouched for the first account to claim.
 */
async function migrateOwnedRecords(database: IDBDatabase): Promise<void> {
  const [sessions, images] = await Promise.all([
    readStore(database, SESSION_STORE),
    readStore(database, IMAGE_STORE),
  ]);
  const sessionMoves = new Map<string, StoredRecord>();
  const imageMoves = new Map<string, StoredRecord>();
  const sessionSources: Array<{ from: string; to: string }> = [];
  const imageSources: Array<{ from: string; to: string }> = [];

  for (const record of sessions) {
    const canonical = canonicalSessionRecord(record);
    if (!canonical) continue;
    const current = sessionMoves.get(canonical.id);
    sessionMoves.set(canonical.id, chooseNewestRecord(current, canonical));
    sessionSources.push({ from: record.id, to: canonical.id });
  }
  for (const record of images) {
    const canonical = canonicalImageRecord(record);
    if (!canonical) continue;
    const current = imageMoves.get(canonical.id);
    imageMoves.set(canonical.id, chooseNewestRecord(current, canonical));
    imageSources.push({ from: record.id, to: canonical.id });
  }

  const changedSessions = sessionSources.some((move) => move.from !== move.to)
    || [...sessionMoves.values()].some((record) => !sessions.some((source) => source.id === record.id));
  const changedImages = imageSources.some((move) => move.from !== move.to)
    || [...imageMoves.values()].some((record) => !images.some((source) => source.id === record.id));
  if (!changedSessions && !changedImages) return;

  const stores: string[] = [];
  if (changedSessions) stores.push(SESSION_STORE);
  if (changedImages) stores.push(IMAGE_STORE);
  const transaction = database.transaction(stores, "readwrite");
  if (changedSessions) {
    const store = transaction.objectStore(SESSION_STORE);
    sessionSources.forEach(({ from, to }) => {
      if (from !== to) store.delete(from);
    });
    sessionMoves.forEach((record) => store.put(record));
  }
  if (changedImages) {
    const store = transaction.objectStore(IMAGE_STORE);
    imageSources.forEach(({ from, to }) => {
      if (from !== to) store.delete(from);
    });
    imageMoves.forEach((record) => store.put(record));
  }
  await transactionComplete(transaction);
}

async function scopedDatabase(): Promise<IDBDatabase> {
  const database = await openDatabase();
  if (!scopedRecordsPromise) {
    scopedRecordsPromise = migrateOwnedRecords(database).catch((error) => {
      scopedRecordsPromise = undefined;
      throw error;
    });
  }
  await scopedRecordsPromise;
  return database;
}

async function getAll(storeName: string): Promise<StoredRecord[]> {
  const database = await scopedDatabase();
  const transaction = database.transaction(storeName, "readonly");
  return requestResult(transaction.objectStore(storeName).getAll());
}

/** The complete history index is never limited by the body-cache budget. */
export function trimHistorySessions(sessions: StudyRecord[], _limit?: number): StudyRecord[] {
  return [...sessions].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

// History images use a distinct id namespace and are deleted only with their
// owning History session. Wrong-book images keep their independent lifecycle.
export function historyImageId(
  sessionId: string | number | null | undefined,
  messageIndex: string | number | null | undefined,
  imageIndex: string | number | null | undefined,
): string {
  return `history-img-${sessionId}-${messageIndex}-${imageIndex}`;
}

function ownedHistoryImageIds(session: StudyRecord | null | undefined): string[] {
  return sessionImageIds(session).filter((id) => String(id).startsWith("history-img-"));
}

// 兼容旧数据检查工具：旧 History 可能仍带有图片引用，但这些引用不再参与
// 当前 History 的写入或清理生命周期。
export function sessionImageIds(session: StudyRecord | null | undefined): string[] {
  const ids: string[] = [];
  for (const message of session?.messages || []) {
    if (Array.isArray(message?.imageIds)) {
      for (const id of message.imageIds) if (id) ids.push(id);
    }
  }
  return ids;
}

function nextHistoryFence(previous: HistoryWriteFence | undefined, ownerId: string, id: string, deleted: boolean): HistoryWriteFence {
  const version = (previous?.version ?? 0) + 1;
  if (!Number.isSafeInteger(version)) throw new LocalStudyStorageError(storageCopy.conversationChanged, "history_write_superseded");
  return { id, ownerId: `history-write:${ownerId}`, accountId: ownerId, kind: "history_write_fence", createdAt: Number.MAX_SAFE_INTEGER, version, token: crypto.randomUUID(), deleted };
}

/** Reserve before any image/network await, including in another tab/runtime. */
export async function reserveHistoryWrite(
  ownerId: unknown,
  sessionId: unknown,
  { requireExisting = false }: { requireExisting?: boolean } = {},
): Promise<HistoryWriteTicket> {
  const owner = normalizeOwnerId(ownerId);
  const localId = normalizeRecordId(sessionId);
  const id = scopedStorageKey("session", owner, localId);
  const database = await scopedDatabase();
  const transaction = database.transaction([SESSION_STORE, HISTORY_WRITE_STORE], "readwrite");
  const done = transactionComplete(transaction);
  const fences = transaction.objectStore(HISTORY_WRITE_STORE);
  const previous = await requestResult<HistoryWriteFence | undefined>(fences.get(id));
  const session = await requestResult(transaction.objectStore(SESSION_STORE).get(id));
  if (previous?.deleted || (requireExisting && !session)) {
    await done;
    throw new LocalStudyStorageError(storageCopy.conversationChanged, "history_deleted");
  }
  const next = { ...nextHistoryFence(previous, owner, id, false), reserved: true,
    ...(previous?.metadata ? { metadata: previous.metadata } : {}) };
  fences.put(next);
  await done;
  return { ownerId: owner, sessionId: localId, version: next.version, token: next.token };
}

function supersededHistoryWrite(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === "history_write_superseded" || code === "history_deleted";
}
export { supersededHistoryWrite };

/** Merge only user-edited fields into the latest row in one transaction. Keeping
 * the fence token/version lets a reply already saving its images finish safely. */
export async function patchHistorySessionMetadata(
  ownerId: unknown,
  sessionId: unknown,
  patch: HistoryMetadataPatch,
): Promise<StoredRecord> {
  const owner = normalizeOwnerId(ownerId);
  const id = scopedStorageKey("session", owner, sessionId);
  const database = await scopedDatabase();
  const transaction = database.transaction([SESSION_STORE, HISTORY_WRITE_STORE], "readwrite");
  const done = transactionComplete(transaction);
  const store = transaction.objectStore(SESSION_STORE);
  const fences = transaction.objectStore(HISTORY_WRITE_STORE);
  const previous = await requestResult<StoredRecord | undefined>(store.get(id));
  const fence = await requestResult<HistoryWriteFence | undefined>(fences.get(id));
  if (!previous || fence?.deleted) {
    await done;
    throw new LocalStudyStorageError(storageCopy.conversationChanged, "history_deleted");
  }
  // Pick fields explicitly so an accidental full-session argument cannot replace its body.
  const fields: HistoryMetadataPatch = {
    ...(typeof patch.title === "string" ? { title: patch.title } : {}),
    ...(typeof patch.wrongBookEntryId === "string" ? { wrongBookEntryId: patch.wrongBookEntryId } : {}),
  };
  const updatedAt = new Date(Math.max(Date.now(), Date.parse(previous.updatedAt || "") || 0)).toISOString();
  const next = { ...previous, ...fields, updatedAt };
  store.put(next);
  fences.put({ ...(fence || nextHistoryFence(undefined, owner, id, false)),
    metadata: { ...fence?.metadata, ...fields } });
  await done;
  return toPublicSession(next);
}

// The legacy prune option is accepted for callers from older runtimes; it never deletes history.
export async function saveHistorySession(
  session: StudyRecord,
  { writeTicket }: { prune?: boolean; writeTicket?: HistoryWriteTicket } = {},
): Promise<StudyRecord[]> {
  const ownerId = normalizeOwnerId(session?.ownerId);
  const sessionId = normalizeRecordId(session.id);
  const id = scopedStorageKey("session", ownerId, sessionId);
  const database = await scopedDatabase();
  const transaction = database.transaction([SESSION_STORE, HISTORY_WRITE_STORE], "readwrite");
  const done = transactionComplete(transaction);
  const store = transaction.objectStore(SESSION_STORE);
  const fences = transaction.objectStore(HISTORY_WRITE_STORE);
  const fence = await requestResult<HistoryWriteFence | undefined>(fences.get(id));
  if (fence?.deleted || (writeTicket && (writeTicket.ownerId !== ownerId || writeTicket.sessionId !== sessionId || writeTicket.version !== fence?.version || writeTicket.token !== fence?.token))) {
    await done;
    throw new LocalStudyStorageError(storageCopy.conversationChanged, fence?.deleted ? "history_deleted" : "history_write_superseded");
  }
  const previous = await requestResult(store.get(id));
  // Full direct writes still supersede older reservations. Metadata patches use
  // their own transaction above and survive stale teaching snapshots/tickets.
  fences.put({ ...nextHistoryFence(fence, ownerId, id, false),
    ...(writeTicket && fence?.metadata ? { metadata: fence.metadata } : {}) });
  store.put(storedSession(preserveNotebookStudyPlacement(previous ? { ...previous, id: publicRecordId(previous) } : null,
    preserveClassroom(previous, { ...session, ...(writeTicket ? fence?.metadata : {}),
      ...(writeTicket && fence?.metadata && Date.parse(previous?.updatedAt || "") > Date.parse(session.updatedAt || "") ? { updatedAt: previous.updatedAt } : {}),
      ...(previous?.cloudCanonical ? { cloudCanonical: true } : {}) })), ownerId));
  await done;
  return [];
}

/** Sidecar CAS deliberately leaves the teaching write ticket intact. Both writes
 * read/merge within IDB transactions, so neither may overwrite the other. */
export async function updateTeammateClassroom(ownerId: string, sessionId: string,
  expected: { epoch: string; revision: number } | null,
  change: (current: TeammateClassroom | null, session: StudyRecord) => TeammateClassroom | null,
): Promise<TeammateClassroom | null> {
  const owner = normalizeOwnerId(ownerId);
  const database = await scopedDatabase();
  const tx = database.transaction([SESSION_STORE, HISTORY_WRITE_STORE], "readwrite");
  const done = transactionComplete(tx);
  const store = tx.objectStore(SESSION_STORE);
  const key = scopedStorageKey("session", owner, sessionId);
  const session = await requestResult<StoredRecord | undefined>(store.get(key));
  const fence = await requestResult<HistoryWriteFence | undefined>(tx.objectStore(HISTORY_WRITE_STORE).get(key));
  if (!session || fence?.deleted || session.summaryOnly) {
    await done; throw new Error("teammate_history_deleted");
  }
  const current = validClassroom(session.teammates) ? session.teammates : null;
  if (expected ? current?.epoch !== expected.epoch || current.revision !== expected.revision : current !== null) {
    await done; throw new Error("teammate_changed");
  }
  let next: TeammateClassroom | null;
  try {
    next = change(current, { ...session, id: publicRecordId(session) });
    if (next !== null && (!validClassroom(next) || (current && (next.revision !== current.revision + 1 || next.epoch !== current.epoch)))) throw new Error("invalid_teammate_state");
  } catch (error) { tx.abort(); await done.catch(() => {}); throw error; }
  store.put({ ...session, teammates: next, updatedAt: new Date().toISOString() });
  await done;
  // Open chats re-read their room and the teammates cloud sync schedules a round.
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(TEAMMATES_ROOM_CHANGED, { detail: { ownerId: owner, sessionId } }));
  return next;
}
export const TEAMMATES_ROOM_CHANGED = "studywam:teammates-room-changed";

/** P4 restore is a compare-and-swap in the SAME DB transaction as the images.
 * A reply arriving after a local save must not overwrite the user's new turn.
 */
export async function restoreCloudConversation({
  ownerId,
  expected,
  session,
  images = [],
}: {
  ownerId: unknown;
  expected: unknown;
  session: StudyRecord;
  images?: Array<{ id: string; blob: Blob }>;
}): Promise<void> {
  const owner = normalizeOwnerId(ownerId);
  const database = await scopedDatabase();
  const transaction = database.transaction([SESSION_STORE, IMAGE_STORE, HISTORY_WRITE_STORE], "readwrite");
  const done = transactionComplete(transaction);
  const store = transaction.objectStore(SESSION_STORE);
  const current = toPublicSession(await requestResult(store.get(scopedStorageKey("session", owner, session.id))));
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    transaction.abort();
    await done.catch(() => {});
    throw new LocalStudyStorageError(storageCopy.conversationChanged, "conversation_local_changed");
  }
  const id = scopedStorageKey("session", owner, session.id);
  const fences = transaction.objectStore(HISTORY_WRITE_STORE);
  const fence = await requestResult<HistoryWriteFence | undefined>(fences.get(id));
  if (fence?.deleted) {
    await done;
    throw new LocalStudyStorageError(storageCopy.conversationChanged, "history_deleted");
  }
  fences.put(nextHistoryFence(fence, owner, id, false));
  for (const image of images) transaction.objectStore(IMAGE_STORE).put(storedImage({
    ownerId: owner, id: image.id, blob: image.blob, createdAt: session.createdAt,
  }));
  store.put(storedSession({ ...session, ownerId: owner, cloudCanonical: true, cacheAccessedAt: Date.now() }, owner));
  await done;
}

/** Legacy summary ingress is checked atomically against canonical storage, not a stale React list. */
export async function applyLegacyHistorySummary(
  ownerId: unknown,
  session: StudyRecord,
  deleted: boolean = false,
): Promise<void> {
  const owner = normalizeOwnerId(ownerId);
  const database = await scopedDatabase();
  const tx = database.transaction([SESSION_STORE, HISTORY_WRITE_STORE], "readwrite");
  const done = transactionComplete(tx);
  const store = tx.objectStore(SESSION_STORE);
  const key = scopedStorageKey("session", owner, session.id);
  const fence = await requestResult<HistoryWriteFence | undefined>(tx.objectStore(HISTORY_WRITE_STORE).get(key));
  if (fence?.deleted) { await done; return; }
  const current = await requestResult(store.get(key));
  if (current?.summaryOnly && current.cloudBody && !deleted) {
    store.put(storedSession({ ...current, ...session, messages: [], summaryOnly: true, cloudCanonical: true, cloudBody: true }, owner));
  }
  if (!current?.cloudCanonical && (!current || current.summaryOnly || !current.messages?.length)) {
    if (deleted) store.delete(key);
    else store.put(storedSession(session, owner));
  }
  await done;
}

/** 未经裁剪的真实条数，用来判断“这次保存会不会删掉东西”。 */
export async function countHistorySessions(ownerId: unknown): Promise<number> {
  const normalizedOwnerId = optionalOwnerId(ownerId);
  if (!normalizedOwnerId) return 0;
  const sessions = await getAll(SESSION_STORE);
  return sessions.filter((session) => isOwnedRecord(session, normalizedOwnerId)).length;
}
export async function countPrunableHistorySessions(ownerId: unknown): Promise<number> {
  return (await readAllHistorySessionsRaw(ownerId)).filter(session => !isTeammateConversationSession(session)).length;
}


export async function listHistorySessions(
  ownerId: unknown,
  options: { prune?: boolean; onPruned?: (pruned: StudyRecord[]) => void } = {},
): Promise<StudyRecord[]> {
  const normalizedOwnerId = optionalOwnerId(ownerId);
  if (!normalizedOwnerId) return [];
  const sessions = await getAll(SESSION_STORE);
  // Teammates-page conversations have their own page and never appear in study history.
  return trimHistorySessions(
    sessions
      .filter((session) => isOwnedRecord(session, normalizedOwnerId) && !isTeammateConversationSession(toPublicSession(session)))
      .map(toPublicSession)
      .map(cleanHistorySessionText)
  );
}

// 迁移前快照和手动备份需要读取完整内容，而不是经过数量限制的历史列表。
// 普通页面继续使用 listHistorySessions；传入 ownerId 时，备份只读取当前账号。
export async function readAllHistorySessionsRaw(ownerId: unknown): Promise<StudyRecord[]> {
  const sessions = await getAll(SESSION_STORE);
  const normalizedOwnerId = optionalOwnerId(ownerId);
  return sessions
    .filter((session) => !normalizedOwnerId || isOwnedRecord(session, normalizedOwnerId))
    .map(toPublicSession);
}

/** One owner-scoped History record by its public id, without scanning every
 * transcript. Same shape as an entry of readAllHistorySessionsRaw. */
export async function readHistorySessionRaw(ownerId: unknown, sessionId: unknown): Promise<StudyRecord | null> {
  const owner = normalizeOwnerId(ownerId);
  const database = await scopedDatabase();
  const transaction = database.transaction(SESSION_STORE, "readonly");
  const record = await requestResult<StoredRecord | undefined>(
    transaction.objectStore(SESSION_STORE).get(scopedStorageKey("session", owner, normalizeRecordId(sessionId))),
  );
  return record && isOwnedRecord(record, owner) ? toPublicSession(record) : null;
}

export async function replaceAllHistorySessionsRaw(sessions: StudyRecord[] = []): Promise<void> {
  if (!Array.isArray(sessions)) {
    throw new LocalStudyStorageError(storageCopy.historySnapshotInvalid, "invalid_snapshot");
  }
  const database = await scopedDatabase();
  const transaction = database.transaction([SESSION_STORE, HISTORY_WRITE_STORE], "readwrite");
  const store = transaction.objectStore(SESSION_STORE);
  const complete = transactionComplete(transaction);
  const fences = transaction.objectStore(HISTORY_WRITE_STORE);
  const previousFences = new Map((await requestResult<Array<HistoryWriteFence | StoredRecord>>(fences.getAll()))
    .filter((row): row is HistoryWriteFence => row.kind === "history_write_fence")
    .map(fence => [fence.id, fence]));
  previousFences.forEach(fence => fences.put(nextHistoryFence(fence, fence.accountId, fence.id, true)));
  store.clear();
  sessions.forEach((session) => {
    if (optionalOwnerId(session?.ownerId)) {
      const record = storedSession(session);
      fences.put(nextHistoryFence(previousFences.get(record.id), record.ownerId as string, record.id, false));
      store.put(record);
    }
    else store.put(session);
  });
  await complete;
}

/** Replace only one account's history, preserving every other account's rows. */
export async function replaceHistorySessionsForOwner(
  ownerId: unknown,
  sessions: StudyRecord[] = [],
): Promise<StudyRecord[]> {
  const normalizedOwnerId = normalizeOwnerId(ownerId);
  if (!Array.isArray(sessions)) {
    throw new LocalStudyStorageError(storageCopy.historySnapshotInvalid, "invalid_snapshot");
  }
  const hasExplicitOwner = sessions.some((session) => optionalOwnerId(session?.ownerId));
  const selectedSessions = sessions
    .filter((session) => {
      const sessionOwnerId = optionalOwnerId(session?.ownerId);
      return hasExplicitOwner ? sessionOwnerId === normalizedOwnerId : !sessionOwnerId;
    })
    .map((session) => storedSession({ ...session, id: publicRecordId(session) }, normalizedOwnerId));

  const database = await scopedDatabase();
  const transaction = database.transaction([SESSION_STORE, HISTORY_WRITE_STORE], "readwrite");
  const done = transactionComplete(transaction);
  const store = transaction.objectStore(SESSION_STORE);
  const allSessions = await requestResult<StoredRecord[]>(store.getAll());
  const currentOwnerSessions = allSessions.filter((session) => isOwnedRecord(session, normalizedOwnerId));
  const fences = transaction.objectStore(HISTORY_WRITE_STORE);
  const previousFences = new Map((await requestResult<Array<HistoryWriteFence | StoredRecord>>(fences.getAll()))
    .filter((row): row is HistoryWriteFence => row.kind === "history_write_fence")
    .map(fence => [fence.id, fence]));
  previousFences.forEach(fence => {
    if (fence.accountId === normalizedOwnerId) fences.put(nextHistoryFence(fence, normalizedOwnerId, fence.id, true));
  });
  currentOwnerSessions.forEach((session) => store.delete(session.id));
  selectedSessions.forEach((session) => {
    fences.put(nextHistoryFence(previousFences.get(session.id), normalizedOwnerId, session.id, false));
    store.put(session);
  });
  await done;

  return selectedSessions.map(toPublicSession);
}

export async function deleteHistorySession(ownerId: unknown, id: unknown): Promise<boolean> {
  const normalizedOwnerId = optionalOwnerId(ownerId);
  const normalizedId = String(id || "").trim();
  if (!normalizedOwnerId || !normalizedId) return false;
  const database = await scopedDatabase();
  const transaction = database.transaction([SESSION_STORE, IMAGE_STORE, HISTORY_WRITE_STORE], "readwrite");
  const done = transactionComplete(transaction);
  const key = scopedStorageKey("session", normalizedOwnerId, normalizedId);
  const store = transaction.objectStore(SESSION_STORE);
  const stored = await requestResult<StoredRecord | undefined>(store.get(key));
  const fences = transaction.objectStore(HISTORY_WRITE_STORE);
  const fence = await requestResult<HistoryWriteFence | undefined>(fences.get(key));
  fences.put({ ...nextHistoryFence(fence, normalizedOwnerId, key, true), cloudDeletePending: !isTeammateConversationSession(toPublicSession(stored)) });
  store.delete(key);
  const imageStore = transaction.objectStore(IMAGE_STORE);
  ownedHistoryImageIds(stored).forEach((imageId) => {
    imageStore.delete(scopedStorageKey("image", normalizedOwnerId, imageId));
  });
  await done;
  // Pictures attached to this conversation's teammate messages live in their own store and go with it.
  await deleteTeammateImages(normalizedOwnerId, normalizedId).catch(() => {});
  return Boolean(stored);
}

export async function clearHistorySessions(ownerId: unknown): Promise<StudyRecord[]> {
  const normalizedOwnerId = optionalOwnerId(ownerId);
  if (!normalizedOwnerId) return [];
  const database = await scopedDatabase();
  const transaction = database.transaction([SESSION_STORE, IMAGE_STORE, HISTORY_WRITE_STORE], "readwrite");
  const done = transactionComplete(transaction);
  const store = transaction.objectStore(SESSION_STORE);
  const allSessions = await requestResult<StoredRecord[]>(store.getAll());
  const targetSessions = allSessions.filter((session) => isOwnedRecord(session, normalizedOwnerId));
  const fences = transaction.objectStore(HISTORY_WRITE_STORE);
  const allFences = (await requestResult<Array<HistoryWriteFence | StoredRecord>>(fences.getAll()))
    .filter((row): row is HistoryWriteFence => row.kind === "history_write_fence");
  const previousFences = new Map(allFences.map(fence => [fence.id, fence]));
  // Include reservations whose initial history transaction is still pending.
  const keys = new Set([...targetSessions.map(session => session.id), ...allFences.filter(fence => fence.accountId === normalizedOwnerId).map(fence => fence.id)]);
  keys.forEach(id => fences.put({ ...nextHistoryFence(previousFences.get(id), normalizedOwnerId, id, true),
    cloudDeletePending: !isTeammateConversationSession(toPublicSession(targetSessions.find(session => session.id === id))) }));
  const imageStore = transaction.objectStore(IMAGE_STORE);
  targetSessions.forEach((session) => store.delete(session.id));
  targetSessions.forEach((session) => ownedHistoryImageIds(session).forEach((imageId) => {
    imageStore.delete(scopedStorageKey("image", normalizedOwnerId, imageId));
  }));
  await done;
  await deleteOwnerTeammateImages(normalizedOwnerId).catch(() => {});
  return targetSessions.map(toPublicSession);
}

/** Compatibility entry point. Cache eviction is separate from explicit deletion. */
export async function pruneHistorySessions(_ownerId: unknown): Promise<StudyRecord[]> {
  return [];
}

/** Deleted fences double as a durable deletion outbox, including after an offline restart. */
export async function deletedHistorySessionIds(ownerId: unknown): Promise<string[]> {
  const owner = normalizeOwnerId(ownerId);
  const rows = await getAll(HISTORY_WRITE_STORE);
  return rows.filter(row => row.kind === "history_write_fence" && row.accountId === owner && row.deleted && row.cloudDeletePending)
    .map(row => decodeURIComponent(row.id.split(STORAGE_KEY_SEPARATOR).at(-1)!));
}

export async function confirmHistoryCloudDeletion(ownerId: string, sessionId: string): Promise<void> {
  const database = await scopedDatabase();
  const tx = database.transaction(HISTORY_WRITE_STORE, "readwrite");
  const done = transactionComplete(tx);
  const store = tx.objectStore(HISTORY_WRITE_STORE);
  const id = scopedStorageKey("session", ownerId, sessionId);
  const fence = await requestResult<HistoryWriteFence | undefined>(store.get(id));
  if (fence?.deleted) store.put({ ...fence, cloudDeletePending: false });
  await done;
}

/** Publish cloud index metadata without overwriting a body or resurrecting a deleted row. */
export async function cacheCloudHistorySummary(ownerId: string, summary: StudyRecord): Promise<boolean> {
  const database = await scopedDatabase();
  const tx = database.transaction([SESSION_STORE, HISTORY_WRITE_STORE], "readwrite");
  const done = transactionComplete(tx);
  const store = tx.objectStore(SESSION_STORE);
  const id = scopedStorageKey("session", ownerId, summary.id);
  const fence = await requestResult<HistoryWriteFence | undefined>(tx.objectStore(HISTORY_WRITE_STORE).get(id));
  const current = await requestResult<StoredRecord | undefined>(store.get(id));
  let changed = false;
  if (!fence?.deleted && (!current || current.summaryOnly)) {
    const next = storedSession({ subject: "math", historyType: "solve", cloudSummaryComplete: false, ...current, ...summary,
      ownerId, summaryOnly: true, cloudCanonical: true, cloudBody: true, messages: [] }, ownerId);
    if (JSON.stringify(current) !== JSON.stringify(next)) { store.put(next); changed = true; }
  }
  await done;
  return changed;
}

/** The hash was checked against a confirmed sync receipt; CAS protects later edits/tickets. */
export async function evictCloudHistoryBody(ownerId: string, expected: StudyRecord): Promise<boolean> {
  const database = await scopedDatabase();
  const tx = database.transaction([SESSION_STORE, HISTORY_WRITE_STORE], "readwrite");
  const done = transactionComplete(tx);
  const store = tx.objectStore(SESSION_STORE);
  const id = scopedStorageKey("session", ownerId, expected.id);
  const current = toPublicSession(await requestResult<StoredRecord | undefined>(store.get(id)));
  const fence = await requestResult<HistoryWriteFence | undefined>(tx.objectStore(HISTORY_WRITE_STORE).get(id));
  // Local attachment bytes and classroom discussions have their own cloud contracts.
  if (fence?.deleted || fence?.reserved || JSON.stringify(current) !== JSON.stringify(expected) || current?.summaryOnly
    || Object.hasOwn(current || {}, "teammates") || sessionImageIds(current).length || isTeammateConversationSession(current)) {
    await done; return false;
  }
  store.put(storedSession({ ...conversationHistorySummary(current!),
    messages: [], summaryOnly: true, cloudCanonical: true, cloudBody: true, cloudSummaryComplete: true }, ownerId));
  // Invalidate a reserved write that started before eviction, without creating a deletion.
  tx.objectStore(HISTORY_WRITE_STORE).put(nextHistoryFence(fence, ownerId, id, false));
  await done;
  return true;
}

/**
 * Save one or more wrong-book images in one IndexedDB transaction. This keeps
 * the quota calculation and the image writes consistent for a multi-image
 * wrong-book entry; a failed transaction leaves no partially written batch.
 */
export async function saveWrongBookImages({
  ownerId,
  images = [],
  writeTicket,
}: {
  ownerId: unknown;
  images?: ImageInput[];
  writeTicket?: HistoryWriteTicket;
}): Promise<string[]> {
  const normalizedOwnerId = normalizeOwnerId(ownerId);
  if (!Array.isArray(images)) {
    throw new LocalStudyStorageError(storageCopy.noImage, "invalid_image");
  }
  const now = new Date().toISOString();
  // createdAt 可能来自旧记录的数字时间戳，落库时统一保留原值。
  const candidates = new Map<string, { id: string; blob: Blob; createdAt: string | number }>();
  for (const image of images) {
    const normalizedId = normalizeRecordId(image?.id);
    const blob = image?.blob;
    if (typeof Blob === "undefined" || !(blob instanceof Blob)) {
      throw new LocalStudyStorageError(storageCopy.noImage, "invalid_image");
    }
    candidates.set(normalizedId, {
      id: normalizedId,
      blob,
      createdAt: image?.createdAt || now,
    });
  }
  if (candidates.size === 0) return [];

  const storedImages = await getAll(IMAGE_STORE);
  const ownerImages = storedImages.filter((image) => isOwnedRecord(image, normalizedOwnerId));
  const previousById = new Map(
    ownerImages.map((image) => [publicRecordId(image), image])
  );
  const currentBytes = ownerImages.reduce((sum, image) => sum + Number(image.size || image.blob?.size || 0), 0);
  const replacedBytes = [...candidates.keys()].reduce(
    (sum, imageId) => sum + Number(previousById.get(imageId)?.size || previousById.get(imageId)?.blob?.size || 0),
    0,
  );
  const importedBytes = [...candidates.values()].reduce((sum, image) => sum + image.blob.size, 0);
  const nextBytes = currentBytes - replacedBytes + importedBytes;
  if (nextBytes > LOCAL_IMAGE_LIMIT_BYTES) {
    throw new LocalStudyStorageError(
      storageCopy.imagesLimit,
      "image_limit"
    );
  }

  const database = await scopedDatabase();
  const transaction = database.transaction(writeTicket ? [IMAGE_STORE, HISTORY_WRITE_STORE] : IMAGE_STORE, "readwrite");
  const done = transactionComplete(transaction);
  if (writeTicket) {
    const fence = await requestResult<HistoryWriteFence | undefined>(transaction.objectStore(HISTORY_WRITE_STORE)
      .get(scopedStorageKey("session", normalizedOwnerId, writeTicket.sessionId)));
    if (writeTicket.ownerId !== normalizedOwnerId || fence?.deleted || writeTicket.version !== fence?.version || writeTicket.token !== fence?.token) {
      await done;
      throw new LocalStudyStorageError(storageCopy.conversationChanged, fence?.deleted ? "history_deleted" : "history_write_superseded");
    }
  }
  const store = transaction.objectStore(IMAGE_STORE);
  candidates.forEach(({ id, blob, createdAt }) => store.put(storedImage({
    ownerId: normalizedOwnerId,
    id,
    blob,
    size: blob.size,
    createdAt,
  })));
  try {
    await done;
  } catch (error) {
    if ((error as { name?: string } | null)?.name === "QuotaExceededError") {
      throw new LocalStudyStorageError(storageCopy.quotaExceeded, "quota_exceeded");
    }
    throw error;
  }
  return [...candidates.keys()];
}

export async function saveWrongBookImage({
  ownerId,
  id,
  blob,
  createdAt = new Date().toISOString(),
}: {
  ownerId: unknown;
  id: string | null | undefined;
  blob: Blob;
  createdAt?: string;
}): Promise<string | undefined> {
  const [savedId] = await saveWrongBookImages({
    ownerId,
    images: [{ id, blob, createdAt }],
  });
  return savedId;
}

export async function getWrongBookImage(ownerId: unknown, id: unknown): Promise<StudyRecord | null> {
  const normalizedOwnerId = optionalOwnerId(ownerId);
  const normalizedId = String(id || "").trim();
  if (!normalizedOwnerId || !normalizedId) return null;
  const [image] = await ownedImagesById(normalizedOwnerId, [normalizedId]);
  return toPublicImage(image || null);
}

// Reads images by their scoped key in one transaction instead of loading every stored blob (all accounts share the
// store). Only ids not found that way (records saved before keys were scoped) fall back to this account's own images
// through the ownerId index (audit G3).
async function ownedImagesById(ownerId: string, ids: string[]): Promise<StoredRecord[]> {
  const database = await scopedDatabase();
  const store = database.transaction(IMAGE_STORE, "readonly").objectStore(IMAGE_STORE);
  const direct = await Promise.all(ids.map((id) => requestResult<StoredRecord | undefined>(
    store.get(scopedStorageKey("image", ownerId, id)),
  )));
  const found = new Map<string, StoredRecord>();
  direct.forEach((record, index) => {
    if (record && isOwnedRecord(record, ownerId)) found.set(ids[index], record);
  });
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length) {
    const wanted = new Set(missing);
    const legacyStore = database.transaction(IMAGE_STORE, "readonly").objectStore(IMAGE_STORE);
    const owned = legacyStore.indexNames.contains("ownerId")
      ? await requestResult<StoredRecord[]>(legacyStore.index("ownerId").getAll(ownerId))
      : await requestResult<StoredRecord[]>(legacyStore.getAll());
    for (const record of owned) {
      const id = publicRecordId(record);
      if (wanted.has(id) && isOwnedRecord(record, ownerId) && !found.has(id)) found.set(id, record);
    }
  }
  return ids.map((id) => found.get(id)).filter((record): record is StoredRecord => Boolean(record));
}

export async function listWrongBookImages(
  ownerId: unknown,
  ids: string[] = [],
): Promise<StudyRecord[]> {
  const normalizedOwnerId = optionalOwnerId(ownerId);
  if (!normalizedOwnerId || !Array.isArray(ids)) return [];
  const wantedIds = new Set(ids.map((id) => String(id || "").trim()).filter(Boolean));
  if (wantedIds.size === 0) return [];
  return (await ownedImagesById(normalizedOwnerId, [...wantedIds])).map(toPublicImage);
}

export async function deleteWrongBookImages(ownerId: unknown, ids?: string[] | null): Promise<number> {
  const normalizedOwnerId = optionalOwnerId(ownerId);
  if (!normalizedOwnerId || !Array.isArray(ids)) return 0;
  const uniqueIds = [...new Set(ids.map((id) => String(id || "").trim()).filter(Boolean))];
  if (uniqueIds.length === 0) return 0;
  const targetImages = await ownedImagesById(normalizedOwnerId, uniqueIds);
  if (targetImages.length === 0) return 0;
  const database = await scopedDatabase();
  const transaction = database.transaction(IMAGE_STORE, "readwrite");
  const store = transaction.objectStore(IMAGE_STORE);
  targetImages.forEach((image) => store.delete(image.id));
  await transactionComplete(transaction);
  return targetImages.length;
}

function batchCheckSourceId(ownerId: unknown, jobId: unknown): string {
  return `${String(ownerId || "")}:${String(jobId || "")}`;
}

export function isBatchCheckSourceExpired(
  source: { createdAt?: unknown } | null | undefined,
  now: number = Date.now(),
): boolean {
  const createdAt = Number(source?.createdAt);
  return !Number.isFinite(createdAt)
    || createdAt <= 0
    || now - createdAt > BATCH_CHECK_SOURCE_MAX_AGE_MS;
}

async function pruneBatchCheckSources(ownerId: string | null | undefined, now: number = Date.now()): Promise<void> {
  if (!ownerId) return;
  const sources = await getAll(BATCH_CHECK_SOURCE_STORE);
  const staleIds = sources
    .filter((source) => source.ownerId === ownerId && isBatchCheckSourceExpired(source, now))
    .map((source) => source.id);
  if (staleIds.length === 0) return;

  const database = await openDatabase();
  const transaction = database.transaction(BATCH_CHECK_SOURCE_STORE, "readwrite");
  const store = transaction.objectStore(BATCH_CHECK_SOURCE_STORE);
  staleIds.forEach((id) => store.delete(id));
  await transactionComplete(transaction);
}

// 正在运行的批量检查在 iOS PWA 被系统回收后仍要能继续进入逐题讲解。
// 这里只在当前设备的 IndexedDB 临时保存压缩后的图片；服务端任务留存策略不变。
/**
 * 暂存一次批量检查的原始题面，供任务恢复时还原图片和文字。
 *
 * images 的默认值会让类型推断出 never[]，调用方传真实图片就会报错；这里显式写出
 * 它实际接受的形状（只有带 Blob 的会被留下）。纯类型注解，不改行为。
 */
export async function saveBatchCheckSource({
  ownerId,
  jobId,
  text = "",
  images = [],
  createdAt = Date.now(),
}: {
  ownerId: string | null | undefined;
  jobId: string | null | undefined;
  text?: string;
  images?: Array<{ blob?: Blob | null; mediaType?: string | null }>;
  createdAt?: number;
}): Promise<void> {
  if (!ownerId || !jobId) return;
  await pruneBatchCheckSources(ownerId, createdAt);
  const storedImages = images
    .filter((image): image is { blob: Blob; mediaType?: string | null } => image?.blob instanceof Blob)
    .map((image) => ({
      blob: image.blob,
      mediaType: image.mediaType || image.blob.type || "image/jpeg",
    }));
  const database = await openDatabase();
  const transaction = database.transaction(BATCH_CHECK_SOURCE_STORE, "readwrite");
  transaction.objectStore(BATCH_CHECK_SOURCE_STORE).put({
    id: batchCheckSourceId(ownerId, jobId),
    ownerId,
    jobId,
    text: String(text || ""),
    images: storedImages,
    createdAt: Number(createdAt) || Date.now(),
  });
  await transactionComplete(transaction);
}

export async function getBatchCheckSource(
  ownerId: string | null | undefined,
  jobId: string | null | undefined,
): Promise<BatchCheckSource | null> {
  if (!ownerId || !jobId) return null;
  const database = await openDatabase();
  const transaction = database.transaction(BATCH_CHECK_SOURCE_STORE, "readonly");
  const source = await requestResult<BatchCheckSource | null>(
    transaction.objectStore(BATCH_CHECK_SOURCE_STORE).get(batchCheckSourceId(ownerId, jobId))
  );
  if (!source || !isBatchCheckSourceExpired(source)) return source || null;
  await deleteBatchCheckSource(ownerId, jobId);
  return null;
}

export async function deleteBatchCheckSource(
  ownerId: string | null | undefined,
  jobId: string | null | undefined,
): Promise<void> {
  if (!ownerId || !jobId) return;
  const database = await openDatabase();
  const transaction = database.transaction(BATCH_CHECK_SOURCE_STORE, "readwrite");
  transaction.objectStore(BATCH_CHECK_SOURCE_STORE).delete(batchCheckSourceId(ownerId, jobId));
  await transactionComplete(transaction);
}

export async function mergeLocalStudyBackupRecords({
  sessions = [],
  images = [],
  ownerId,
  prune = true,
  canStoreImages = false,
}: {
  sessions?: StudyRecord[];
  images?: ImageInput[];
  ownerId: unknown;
  prune?: boolean;
  canStoreImages?: boolean;
}): Promise<MergeResult> {
  const normalizedOwnerId = normalizeOwnerId(ownerId);
  const existingImages = await getAll(IMAGE_STORE);

  const localOnlyKeys = [
    "evaluation", "evaluations", "selfClaim", "stuckPoint", "stuckPointEvidence",
    "stuckPointEvidenceMessageId", "annotation", "annotations", "revision", "revisions", "explainProcess",
    "contextTarget", "explainContext",
    "activeDurationMs", "lastStoppedAt", "lastStoppedMessageId", "reportCache",
  ];

  const mergeHistoryRecord = (existing: StudyRecord, imported: StudyRecord): StudyRecord => {
    const importedIsNewer = String(imported.updatedAt || "") > String(existing.updatedAt || "");
    let merged: StudyRecord = importedIsNewer ? { ...existing, ...imported } : { ...existing };
    const importedHasFullMessages = imported.summaryOnly !== true && Array.isArray(imported.messages);
    const existingHasFullMessages = existing.summaryOnly !== true && Array.isArray(existing.messages)
      && existing.messages.length > 0;
    const shouldHydrateMessages = importedHasFullMessages
      && (existing.summaryOnly === true || !existingHasFullMessages);

    if (shouldHydrateMessages) {
      // 上面已用 Array.isArray 确认过 imported.messages 是数组，这里只是把类型告诉编译器。
      merged = { ...merged, messages: [...imported.messages!], summaryOnly: false };
    } else if (existingHasFullMessages) {
      // A newer summary must never compress a complete local conversation.
      merged.messages = existing.messages;
      merged.summaryOnly = false;
    }

    localOnlyKeys.forEach((key) => {
      if (Object.prototype.hasOwnProperty.call(existing, key)) {
        merged[key] = existing[key];
      } else if (!Object.prototype.hasOwnProperty.call(merged, key)
        && Object.prototype.hasOwnProperty.call(imported, key)) {
        merged[key] = imported[key];
      }
    });
    // A full local classroom sidecar is only changed through updateTeammateClassroom's
    // CAS; an import must not undo a local erasure or replace a pending reply.
    // Summary stubs have no CAS-owned sidecar and may still be hydrated.
    const filled = fillMissingRecordFields(merged, imported) as StudyRecord;
    return preserveNotebookStudyPlacement(existing,
      existing.summaryOnly === true ? filled : preserveClassroom(existing, filled));
  };

  const mergeOwnerSessions = (ownerSessions: StudyRecord[]) => {
    // 备份里可能混入缺 id 的会话；保留 undefined 键，和迁移前的合并行为一致。
    const mergedSessionsById = new Map<string | undefined, StudyRecord>(
      ownerSessions.map((session) => [session.id, session]),
    );
    let historyAdded = 0;
    let historyUpdated = 0;
    sessions.forEach((session) => {
      const imported = { ...session, ownerId: normalizedOwnerId };
      const existing = mergedSessionsById.get(imported.id);
      if (!existing) {
        mergedSessionsById.set(imported.id, imported);
        historyAdded += 1;
        return;
      }
      const importedIsNewer = String(imported.updatedAt || "") > String(existing.updatedAt || "");
      const importedHasFullMessages = imported.summaryOnly !== true && Array.isArray(imported.messages);
      const existingNeedsMessages = existing.summaryOnly === true
        || !Array.isArray(existing.messages)
        || existing.messages.length === 0;
      const hasRecoverableFields = localOnlyKeys.some((key) => (
        !Object.prototype.hasOwnProperty.call(existing, key)
        && Object.prototype.hasOwnProperty.call(imported, key)
      ));
      if (importedIsNewer || (importedHasFullMessages && existingNeedsMessages) || hasRecoverableFields) {
        mergedSessionsById.set(imported.id, mergeHistoryRecord(existing, imported));
        historyUpdated += 1;
      }
    });

    const mergedSessions = trimHistorySessions([...mergedSessionsById.values()]);
    return { mergedSessions, historyAdded, historyUpdated };
  };

  const ownerImages = existingImages.filter((image) => isOwnedRecord(image, normalizedOwnerId));
  const existingImagesById = new Map(ownerImages.map((image) => [publicRecordId(image), image]));
  const newImages = canStoreImages ? images.filter((image): image is ImageInput => (
    Boolean(image?.id)
    && image.blob instanceof Blob
    && !existingImagesById.has(String(image.id))
  )) : [];
  const existingImageBytes = ownerImages.reduce(
    (sum, image) => sum + Number(image.size || image.blob?.size || 0),
    0
  );
  const importedImageBytes = newImages.reduce((sum, image) => sum + image.blob.size, 0);
  if (existingImageBytes + importedImageBytes > LOCAL_IMAGE_LIMIT_BYTES) {
    throw new LocalStudyStorageError(
      storageCopy.importImagesLimit,
      "image_limit"
    );
  }

  const database = await scopedDatabase();
  const transaction = database.transaction([SESSION_STORE, IMAGE_STORE], "readwrite");
  const sessionStore = transaction.objectStore(SESSION_STORE);
  const imageStore = transaction.objectStore(IMAGE_STORE);
  const done = transactionComplete(transaction);
  const latestStoredSessions = await requestResult<StoredRecord[]>(sessionStore.getAll());
  const currentOwnerStored = latestStoredSessions.filter((session) => isOwnedRecord(session, normalizedOwnerId));
  const currentOwnerSessions = currentOwnerStored.map(toPublicSession);
  const { mergedSessions, historyAdded, historyUpdated } = mergeOwnerSessions(currentOwnerSessions);

  const keepSessionIds = new Set(mergedSessions.map((session) => session.id));
  const staleSessions = currentOwnerStored.filter(
    (session) => !keepSessionIds.has(publicRecordId(session))
  );
  staleSessions.forEach((session) => sessionStore.delete(session.id));
  mergedSessions.forEach((session) => sessionStore.put(storedSession(session, normalizedOwnerId)));
  newImages.forEach((image) => {
    imageStore.put(storedImage({
      ownerId: normalizedOwnerId,
      id: image.id,
      blob: image.blob,
      size: image.blob.size,
      createdAt: image.createdAt || new Date().toISOString(),
    }));
  });
  await done;

  return {
    historyAdded,
    historyUpdated,
    historyDeleted: staleSessions.map(toPublicSession),
    imagesAdded: newImages.length,
  };
}

/**
 * The first account after the namespaced localStorage migration owns records
 * created by the old global version. Other accounts never call this with
 * claimLegacy=true, so an unowned legacy record is fail-closed rather than
 * becoming visible to whichever account happens to open the app next.
 */
export async function migrateLegacyStudyStorage(
  ownerId: unknown,
  { claimLegacy = false }: { claimLegacy?: boolean } = {},
): Promise<{ sessionsClaimed: number; imagesClaimed: number }> {
  const normalizedOwnerId = normalizeOwnerId(ownerId);
  if (!claimLegacy) return { sessionsClaimed: 0, imagesClaimed: 0 };

  const [sessions, images] = await Promise.all([
    getAll(SESSION_STORE),
    getAll(IMAGE_STORE),
  ]);
  const legacySessions = sessions.filter((session) => !optionalOwnerId(session?.ownerId));
  const legacyImages = images.filter((image) => !optionalOwnerId(image?.ownerId));
  if (legacySessions.length === 0 && legacyImages.length === 0) {
    return { sessionsClaimed: 0, imagesClaimed: 0 };
  }

  const database = await scopedDatabase();
  const transaction = database.transaction([SESSION_STORE, IMAGE_STORE], "readwrite");
  const sessionStore = transaction.objectStore(SESSION_STORE);
  const imageStore = transaction.objectStore(IMAGE_STORE);
  const existingSessionKeys = new Set(sessions.map((session) => session.id));
  const existingImageKeys = new Set(images.map((image) => image.id));

  let sessionsClaimed = 0;
  for (const session of legacySessions) {
    const canonical = storedSession({ ...session, id: publicRecordId(session) }, normalizedOwnerId);
    sessionStore.delete(session.id);
    if (!existingSessionKeys.has(canonical.id) || canonical.id === session.id) {
      sessionStore.put(canonical);
      sessionsClaimed += 1;
    }
  }

  let imagesClaimed = 0;
  for (const image of legacyImages) {
    const canonical = storedImage({
      ownerId: normalizedOwnerId,
      id: publicRecordId(image),
      blob: image.blob,
      size: image.size,
      createdAt: image.createdAt,
    });
    imageStore.delete(image.id);
    if (!existingImageKeys.has(canonical.id) || canonical.id === image.id) {
      imageStore.put(canonical);
      imagesClaimed += 1;
    }
  }
  await transactionComplete(transaction);
  return { sessionsClaimed, imagesClaimed };
}

function approximateJsonBytes(value: unknown): number {
  const json = JSON.stringify(value);
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(json).byteLength;
  return json.length * 2;
}

export async function getLocalStudyStorageStats(ownerId: unknown): Promise<StorageStats> {
  const normalizedOwnerId = optionalOwnerId(ownerId);
  if (!normalizedOwnerId) {
    return {
      imageBytes: 0,
      imageCount: 0,
      historyBytes: 0,
      historyCount: 0,
      limitBytes: LOCAL_IMAGE_LIMIT_BYTES,
    };
  }
  const [images, sessions] = await Promise.all([getAll(IMAGE_STORE), getAll(SESSION_STORE)]);
  const ownerImages = images.filter((image) => isOwnedRecord(image, normalizedOwnerId));
  const ownerSessions = sessions.filter((session) => isOwnedRecord(session, normalizedOwnerId));
  const imageBytes = ownerImages.reduce((sum, image) => sum + Number(image.size || image.blob?.size || 0), 0);
  const historyBytes = ownerSessions.reduce((sum, session) => sum + approximateJsonBytes(toPublicSession(session)), 0);
  return {
    imageBytes,
    imageCount: ownerImages.length,
    historyBytes,
    historyCount: ownerSessions.length,
    limitBytes: LOCAL_IMAGE_LIMIT_BYTES,
  };
}

export async function requestPersistentLocalStorage(): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.storage?.persist) return false;
  try {
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

export function formatStorageBytes(bytes: unknown): string {
  if (!Number.isFinite(bytes as number) || (bytes as number) <= 0) return "0 MB";
  if ((bytes as number) < 1024 * 1024) return `${Math.max(1, Math.round((bytes as number) / 1024))} KB`;
  return `${((bytes as number) / (1024 * 1024)).toFixed(1)} MB`;
}

// Remove only this account's temporary batch images, leaving other accounts intact.
export async function clearBatchCheckSources(ownerId: unknown): Promise<void> {
  const normalizedOwnerId = optionalOwnerId(ownerId);
  if (!normalizedOwnerId) return;
  const rows = await getAll(BATCH_CHECK_SOURCE_STORE);
  const database = await openDatabase();
  const transaction = database.transaction(BATCH_CHECK_SOURCE_STORE, "readwrite");
  for (const row of rows) {
    if (row.ownerId === normalizedOwnerId) transaction.objectStore(BATCH_CHECK_SOURCE_STORE).delete(row.id);
  }
  await transactionComplete(transaction);
}

/** Account erasure only; ordinary history deletion retains anti-revival fences. */
export async function clearHistoryWriteFences(ownerId: unknown): Promise<void> {
  const owner = optionalOwnerId(ownerId);
  if (!owner) return;
  const database = await scopedDatabase();
  const transaction = database.transaction(HISTORY_WRITE_STORE, "readwrite");
  const done = transactionComplete(transaction);
  const store = transaction.objectStore(HISTORY_WRITE_STORE);
  const rows = await requestResult<Array<HistoryWriteFence | StoredRecord>>(store.getAll());
  for (const row of rows) {
    if (row.kind === "history_write_fence" && row.accountId === owner) store.delete(row.id);
  }
  await done;
}
