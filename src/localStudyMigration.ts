import {
  LocalStudyStorageError,
  readAllHistorySessionsRaw,
  replaceHistorySessionsForOwner,
  replaceAllHistorySessionsRaw,
  type StudyRecord,
} from "./localStudyStorage.ts";
import { storageCopy } from "./copy/storage.ts";

export const LOCAL_MIGRATION_VERSION = 1;
export const LOCAL_MIGRATION_VERSION_KEY = "study-wam-local-migration-version";
export const PRE_MIGRATION_SNAPSHOT_PREFIX = "backup-before-migration-";
export const PRE_MIGRATION_SNAPSHOT_FORMAT = "studywam-pre-migration-snapshot";
export const PRE_MIGRATION_SNAPSHOT_VERSION = 1;
const SNAPSHOT_DB_NAME = "study-wam-migration-snapshots";
const SNAPSHOT_DB_VERSION = 1;
const SNAPSHOT_STORE = "snapshots";
const SNAPSHOT_STORAGE_KEYS = ["error-log", "flashcards", LOCAL_MIGRATION_VERSION_KEY];
const LEGACY_CLAIM_KEY = "studywam-account-v1:legacy-claim";
const FLASHCARD_REFERENCE_KEY_PATTERN = /(?:flashcard|card)(?:id|ids|queue|queues|reference|references)|reviewqueue|cardqueue/i;

// 浏览器存储抽象：真实 localStorage 与测试传入的假实现都满足这三个方法。
interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  length?: number;
  key?(index: number): string | null;
}

// 迁移前快照里保留的旧 localStorage 值：键固定，值可能是 null（表示原键不存在）。
type SnapshotStorageValues = Record<string, string | null>;

interface SnapshotRecord {
  id: string;
  format: string;
  version: number;
  createdAt: string;
  localStorage: SnapshotStorageValues;
  studySessions: StudyRecord[];
  ownerId?: string;
}

interface SnapshotMetadata {
  format: string;
  version: number;
  key: string;
  createdAt: string;
  localStorage: SnapshotStorageValues;
  studySessions: { store: string; count: number };
  ownerId?: string;
}

// 快照读写不经过主数据库，测试会传只有 put/get/delete 的假实现。
interface SnapshotStore {
  put(record: SnapshotRecord): Promise<void>;
  get(id: string): Promise<SnapshotRecord | null>;
  delete(id: string): Promise<void>;
}

interface FlashcardRepair {
  index: number;
  oldId: string | null;
  newId: string;
  reason: "duplicate" | "missing";
}

interface FlashcardReference {
  path: string;
  id: string;
}

let snapshotDatabasePromise: Promise<IDBDatabase> | undefined;
const migrationsInFlight = new WeakMap<StorageLike, Promise<MigrationResult>>();

export class LocalStudyMigrationError extends Error {
  code: string;

  constructor(message: string, code: string = "migration_error", cause: unknown = null) {
    super(message, cause ? { cause } : undefined);
    this.name = "LocalStudyMigrationError";
    this.code = code;
    this.cause = cause;
  }
}

function requireStorage(storage: unknown): StorageLike {
  if (
    !storage
    || typeof (storage as StorageLike).getItem !== "function"
    || typeof (storage as StorageLike).setItem !== "function"
  ) {
    throw new LocalStudyMigrationError(storageCopy.unavailable, "storage_unavailable");
  }
  return storage as StorageLike;
}

function requireSnapshotIndexedDb(): void {
  if (typeof indexedDB === "undefined") {
    throw new LocalStudyMigrationError(
      storageCopy.snapshotUnsupported,
      "snapshot_unsupported"
    );
  }
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Migration snapshot read failed"));
  });
}

function transactionComplete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("Migration snapshot write failed"));
    transaction.onabort = () => reject(transaction.error || new Error("Migration snapshot transaction aborted"));
  });
}

function openSnapshotDatabase(): Promise<IDBDatabase> {
  requireSnapshotIndexedDb();
  if (snapshotDatabasePromise) return snapshotDatabasePromise;

  snapshotDatabasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(SNAPSHOT_DB_NAME, SNAPSHOT_DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(SNAPSHOT_STORE)) {
        const snapshots = database.createObjectStore(SNAPSHOT_STORE, { keyPath: "id" });
        snapshots.createIndex("createdAt", "createdAt");
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      snapshotDatabasePromise = undefined;
      reject(request.error || new Error("Migration snapshot database failed to open"));
    };
    request.onblocked = () => {
      snapshotDatabasePromise = undefined;
      reject(new LocalStudyMigrationError(storageCopy.snapshotBlocked, "snapshot_blocked"));
    };
  });

  return snapshotDatabasePromise;
}

const browserSnapshotStore: SnapshotStore = {
  async put(record: SnapshotRecord): Promise<void> {
    const database = await openSnapshotDatabase();
    const transaction = database.transaction(SNAPSHOT_STORE, "readwrite");
    const complete = transactionComplete(transaction);
    transaction.objectStore(SNAPSHOT_STORE).put(record);
    await complete;
  },

  async get(id: string): Promise<SnapshotRecord | null> {
    const database = await openSnapshotDatabase();
    const transaction = database.transaction(SNAPSHOT_STORE, "readonly");
    return requestResult<SnapshotRecord | null>(transaction.objectStore(SNAPSHOT_STORE).get(id));
  },

  async delete(id: string): Promise<void> {
    const database = await openSnapshotDatabase();
    const transaction = database.transaction(SNAPSHOT_STORE, "readwrite");
    const complete = transactionComplete(transaction);
    transaction.objectStore(SNAPSHOT_STORE).delete(id);
    await complete;
  },
};

function nowDate(now: unknown): Date {
  const value = typeof now === "function" ? (now as () => unknown)() : now;
  const date = value instanceof Date ? value : new Date(value as string);
  if (!Number.isFinite(date.getTime())) throw new LocalStudyMigrationError(storageCopy.snapshotTimeInvalid, "invalid_snapshot");
  return date;
}

function snapshotKeyFor(date: Date, storage: StorageLike): string {
  const base = `${PRE_MIGRATION_SNAPSHOT_PREFIX}${date.toISOString()}`;
  let key = base;
  let suffix = 2;
  while (storage.getItem(key) !== null) key = `${base}-${suffix++}`;
  return key;
}

function readSnapshotStorageValues(storage: StorageLike): SnapshotStorageValues {
  return Object.fromEntries(SNAPSHOT_STORAGE_KEYS.map((key) => [key, storage.getItem(key)]));
}

function writeSnapshotStorageValues(storage: StorageLike, values: SnapshotStorageValues): void {
  SNAPSHOT_STORAGE_KEYS.forEach((key) => {
    const value = values[key] ?? null;
    if (value === null) storage.removeItem(key);
    else storage.setItem(key, value);
  });
}

function writeSnapshotStorageValuesForScope(
  storage: StorageLike,
  values: SnapshotStorageValues,
  ownerScoped: boolean,
): void {
  // Account-scoped recovery returns the old values to the caller so it can
  // write them into that account's namespace. Never put them back into the
  // browser-global legacy keys, where the next account could read them.
  if (ownerScoped) return;
  writeSnapshotStorageValues(storage, values);
}

function snapshotMetadata(record: SnapshotRecord): SnapshotMetadata {
  const metadata: SnapshotMetadata = {
    format: PRE_MIGRATION_SNAPSHOT_FORMAT,
    version: PRE_MIGRATION_SNAPSHOT_VERSION,
    key: record.id,
    createdAt: record.createdAt,
    localStorage: record.localStorage,
    studySessions: {
      store: SNAPSHOT_STORE,
      count: record.studySessions.length,
    },
  };
  const ownerId = String(record.ownerId || "").trim();
  if (ownerId) metadata.ownerId = ownerId;
  return metadata;
}

function parseSnapshotMetadata(raw: string | null, expectedKey: string): SnapshotMetadata {
  let metadata: unknown;
  try {
    metadata = JSON.parse(raw as string);
  } catch (error) {
    throw new LocalStudyMigrationError(storageCopy.snapshotMetaCorrupt, "snapshot_corrupt", error);
  }
  if (
    !metadata
    || (metadata as SnapshotMetadata).format !== PRE_MIGRATION_SNAPSHOT_FORMAT
    || (metadata as SnapshotMetadata).version !== PRE_MIGRATION_SNAPSHOT_VERSION
    || (metadata as SnapshotMetadata).key !== expectedKey
    || !(metadata as SnapshotMetadata).localStorage
    || typeof (metadata as SnapshotMetadata).localStorage !== "object"
  ) {
    throw new LocalStudyMigrationError(storageCopy.snapshotUnsupportedVersion, "snapshot_corrupt");
  }
  return metadata as SnapshotMetadata;
}

function snapshotOwnerId(metadata: SnapshotMetadata | SnapshotRecord | null | undefined): string {
  return String((metadata as SnapshotMetadata)?.ownerId || "").trim();
}

function legacyClaimOwnerId(storage: StorageLike): string {
  const rawClaim = storage.getItem(LEGACY_CLAIM_KEY);
  if (!rawClaim) return "";
  try {
    return String((JSON.parse(rawClaim) as { userId?: unknown })?.userId || "").trim();
  } catch {
    return "unknown";
  }
}

function canAccessSnapshot(metadata: SnapshotMetadata, storage: StorageLike, ownerId: string): boolean {
  const normalizedOwnerId = String(ownerId || "").trim();
  if (!normalizedOwnerId) return true;
  const declaredOwnerId = snapshotOwnerId(metadata);
  if (declaredOwnerId) return declaredOwnerId === normalizedOwnerId;
  // Older snapshots have no owner field. Only the account that claimed the
  // browser's legacy data may use them; an unknown/corrupt claim fails closed.
  return legacyClaimOwnerId(storage) === normalizedOwnerId;
}

async function loadSnapshot(
  snapshotKey: string | null | undefined,
  storage: StorageLike,
  snapshotStore: SnapshotStore,
  ownerId: string = "",
): Promise<SnapshotRecord> {
  if (!snapshotKey || !String(snapshotKey).startsWith(PRE_MIGRATION_SNAPSHOT_PREFIX)) {
    throw new LocalStudyMigrationError(storageCopy.snapshotNotFound, "snapshot_not_found");
  }
  const metadataRaw = storage.getItem(snapshotKey);
  if (!metadataRaw) throw new LocalStudyMigrationError(storageCopy.snapshotNotFound, "snapshot_not_found");
  const metadata = parseSnapshotMetadata(metadataRaw, snapshotKey);
  const record = await snapshotStore.get(snapshotKey);
  if (
    !record
    || record.id !== snapshotKey
    || !Array.isArray(record.studySessions)
    || record.createdAt !== metadata.createdAt
  ) {
    throw new LocalStudyMigrationError(storageCopy.snapshotIncomplete, "snapshot_corrupt");
  }
  if (metadata.studySessions?.count !== record.studySessions.length) {
    throw new LocalStudyMigrationError(storageCopy.snapshotIncomplete, "snapshot_corrupt");
  }
  if (!canAccessSnapshot(metadata, storage, ownerId)) {
    throw new LocalStudyMigrationError(storageCopy.snapshotForbidden, "snapshot_forbidden");
  }
  return record;
}

export interface PreMigrationSnapshot {
  key: string;
  createdAt: string;
  record: SnapshotRecord;
  metadata: SnapshotMetadata;
}

export interface PreMigrationSnapshotOptions {
  storage?: StorageLike;
  readSessions?: (ownerId?: unknown) => Promise<StudyRecord[]>;
  snapshotStore?: SnapshotStore;
  now?: unknown;
  key?: string;
  ownerId?: unknown;
}

export async function createPreMigrationSnapshot({
  storage = globalThis.localStorage,
  readSessions = readAllHistorySessionsRaw,
  snapshotStore = browserSnapshotStore,
  now = () => new Date(),
  key: requestedKey,
  ownerId = "",
}: PreMigrationSnapshotOptions = {}): Promise<PreMigrationSnapshot> {
  const targetStorage = requireStorage(storage);
  const date = nowDate(now);
  let key: string;
  let localStorageValues: SnapshotStorageValues;
  let studySessions: StudyRecord[];

  try {
    key = requestedKey || snapshotKeyFor(date, targetStorage);
    if (!key.startsWith(PRE_MIGRATION_SNAPSHOT_PREFIX) || targetStorage.getItem(key) !== null) {
      throw new LocalStudyMigrationError(storageCopy.snapshotKeyInvalid, "snapshot_invalid_key");
    }
    localStorageValues = readSnapshotStorageValues(targetStorage);
    studySessions = await readSessions();
    if (!Array.isArray(studySessions)) throw new Error("study-sessions is not an array");
  } catch (error) {
    if (error instanceof LocalStudyMigrationError && error.code === "snapshot_invalid_key") throw error;
    throw new LocalStudyMigrationError(storageCopy.snapshotCreateFailed, "snapshot_failed", error);
  }

  const record: SnapshotRecord = {
    id: key,
    format: PRE_MIGRATION_SNAPSHOT_FORMAT,
    version: PRE_MIGRATION_SNAPSHOT_VERSION,
    createdAt: date.toISOString(),
    localStorage: localStorageValues,
    studySessions,
  };
  const normalizedOwnerId = String(ownerId || "").trim();
  if (normalizedOwnerId) record.ownerId = normalizedOwnerId;
  const metadata = snapshotMetadata(record);
  const serializedMetadata = JSON.stringify(metadata);

  try {
    await snapshotStore.put(record);
    try {
      targetStorage.setItem(key, serializedMetadata);
    } catch (error) {
      try {
        if (targetStorage.getItem(key) === serializedMetadata) targetStorage.removeItem(key);
      } catch {
        // 原子性失败信息由外层错误保留；这里不能覆盖原始失败原因。
      }
      throw error;
    }
  } catch (error) {
    try {
      await snapshotStore.delete(key);
    } catch {
      // 快照库清理失败不会改变“迁移已中止”的结论；孤立快照没有恢复入口。
    }
    throw new LocalStudyMigrationError(storageCopy.snapshotSaveFailed, "snapshot_failed", error);
  }

  return {
    key,
    createdAt: record.createdAt,
    record,
    metadata,
  };
}

export interface PreMigrationSnapshotSummary {
  key: string;
  createdAt: string;
  metadata: SnapshotMetadata;
}

export async function getLatestPreMigrationSnapshot({
  storage = globalThis.localStorage,
  ownerId = "",
}: {
  storage?: StorageLike;
  ownerId?: unknown;
} = {}): Promise<PreMigrationSnapshotSummary | null> {
  const targetStorage = requireStorage(storage);
  const candidates: PreMigrationSnapshotSummary[] = [];
  for (let index = 0; index < Number(targetStorage.length || 0); index += 1) {
    const key = targetStorage.key ? targetStorage.key(index) : null;
    if (!key || !key.startsWith(PRE_MIGRATION_SNAPSHOT_PREFIX)) continue;
    try {
      const metadata = parseSnapshotMetadata(targetStorage.getItem(key), key);
      if (!canAccessSnapshot(metadata, targetStorage, String(ownerId || ""))) continue;
      candidates.push({ key, createdAt: metadata.createdAt, metadata });
    } catch {
      // 隐藏恢复入口只选择可验证的快照；损坏元数据不应阻塞应用正常使用。
    }
  }
  candidates.sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)));
  return candidates[0] || null;
}

export interface RestoredPreMigrationSnapshot {
  key: string;
  createdAt: string;
  entriesRaw: string | null;
  flashcardsRaw: string | null;
  studySessions: number;
}

export interface RestorePreMigrationSnapshotOptions {
  // 调用方可能不传 key；loadSnapshot 会对空值直接抛“快照未找到”，保持旧行为。
  snapshotKey?: string;
  storage?: StorageLike;
  readSessions?: (ownerId?: unknown) => Promise<StudyRecord[]>;
  replaceSessions?: (sessions: StudyRecord[]) => Promise<unknown>;
  readOwnerSessions?: (ownerId: string) => Promise<StudyRecord[]>;
  replaceOwnerSessions?: (ownerId: string, sessions: StudyRecord[]) => Promise<unknown>;
  snapshotStore?: SnapshotStore;
  keepMigrationMarker?: boolean;
  historyOwnerId?: unknown;
}

export async function restorePreMigrationSnapshot({
  snapshotKey,
  storage = globalThis.localStorage,
  readSessions = readAllHistorySessionsRaw,
  replaceSessions = replaceAllHistorySessionsRaw,
  readOwnerSessions = readAllHistorySessionsRaw,
  replaceOwnerSessions = replaceHistorySessionsForOwner,
  snapshotStore = browserSnapshotStore,
  keepMigrationMarker = false,
  historyOwnerId = "",
}: RestorePreMigrationSnapshotOptions = {}): Promise<RestoredPreMigrationSnapshot> {
  const targetStorage = requireStorage(storage);
  const snapshot = await loadSnapshot(snapshotKey, targetStorage, snapshotStore, String(historyOwnerId || ""));
  const previousStorageValues = readSnapshotStorageValues(targetStorage);
  const normalizedOwnerId = String(historyOwnerId || "").trim();
  const replaceTargetSessions = normalizedOwnerId
    ? (sessions: StudyRecord[]) => replaceOwnerSessions(normalizedOwnerId, sessions)
    : replaceSessions;
  const previousSessions = normalizedOwnerId
    ? await readOwnerSessions(normalizedOwnerId)
    : await readSessions();
  const snapshotBelongsToOwner = Boolean(
    normalizedOwnerId
    && (snapshotOwnerId(snapshot) === normalizedOwnerId
      || legacyClaimOwnerId(targetStorage) === normalizedOwnerId)
  );
  const restoredSessions = normalizedOwnerId
    ? snapshot.studySessions.filter((session) => {
        const sessionOwnerId = String(session?.ownerId || "").trim();
        return sessionOwnerId === normalizedOwnerId || (!sessionOwnerId && snapshotBelongsToOwner);
      })
    : snapshot.studySessions;
  const restoredStorageValues: SnapshotStorageValues = keepMigrationMarker
    ? { ...snapshot.localStorage, [LOCAL_MIGRATION_VERSION_KEY]: String(LOCAL_MIGRATION_VERSION) }
    : snapshot.localStorage;

  try {
    await replaceTargetSessions(restoredSessions);
    writeSnapshotStorageValuesForScope(targetStorage, restoredStorageValues, Boolean(normalizedOwnerId));
  } catch (error) {
    try {
      await replaceTargetSessions(previousSessions);
      writeSnapshotStorageValuesForScope(targetStorage, previousStorageValues, Boolean(normalizedOwnerId));
    } catch (rollbackError) {
      throw new LocalStudyMigrationError(
        storageCopy.restoreRollbackFailed,
        "restore_rollback_failed",
        rollbackError
      );
    }
    throw new LocalStudyMigrationError(storageCopy.restoreFailed, "restore_failed", error);
  }

  return {
    key: snapshot.id,
    createdAt: snapshot.createdAt,
    entriesRaw: snapshot.localStorage["error-log"],
    flashcardsRaw: snapshot.localStorage.flashcards,
    studySessions: restoredSessions.length,
  };
}

// JSON.parse 出来的旧记录形状不受控；只保证返回数组，元素由各调用方按名判空取用。
function parseRecordArray(raw: string | null, label: string): Record<string, unknown>[] {
  if (raw === null || raw === "") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new LocalStudyMigrationError(storageCopy.unreadable(label), "invalid_local_data", error);
  }
  if (!Array.isArray(parsed)) {
    throw new LocalStudyMigrationError(storageCopy.unreadable(label), "invalid_local_data");
  }
  return parsed as Record<string, unknown>[];
}

function usableTimestamp(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value;
  return null;
}

// 只补 updatedAt，已有值（含空串以外的一切非字符串值）一律保持原样。
export function withUpdatedAt(record: unknown, fallbackUpdatedAt: unknown): unknown {
  if (!record || typeof record !== "object" || Array.isArray(record)) return record;
  const source = record as Record<string, unknown>;
  const current = usableTimestamp(source.updatedAt);
  if (current) return record;
  const fallback =
    usableTimestamp(source.dateAdded)
    || usableTimestamp(source.createdAt)
    || usableTimestamp(fallbackUpdatedAt);
  return fallback ? { ...source, updatedAt: fallback } : { ...source };
}

function defaultFlashcardId(): string {
  if (globalThis.crypto?.randomUUID) return `flashcard-${globalThis.crypto.randomUUID()}`;
  return `flashcard-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function repairFlashcardIds(
  cards: Record<string, unknown>[],
  { makeId = defaultFlashcardId }: { makeId?: (card: Record<string, unknown>, index: number) => string } = {},
): { cards: Record<string, unknown>[]; repairs: FlashcardRepair[] } {
  const usedIds = new Set<string>();
  const repairs: FlashcardRepair[] = [];
  const repaired = cards.map((card, index) => {
    const currentId = typeof card?.id === "string" && card.id.trim() ? card.id : null;
    if (currentId && !usedIds.has(currentId)) {
      usedIds.add(currentId);
      return card;
    }

    let nextId = makeId(card, index);
    while (!nextId || usedIds.has(nextId)) nextId = makeId(card, index);
    usedIds.add(nextId);
    repairs.push({ index, oldId: currentId, newId: nextId, reason: currentId ? "duplicate" : "missing" });
    return { ...card, id: nextId };
  });

  return { cards: repaired, repairs };
}

function isReferenceKey(key: unknown): boolean {
  return FLASHCARD_REFERENCE_KEY_PATTERN.test(String(key));
}

function scanReferenceValue(
  value: unknown,
  path: string,
  targetIds: Set<string>,
  references: FlashcardReference[],
): void {
  if (typeof value === "string") {
    if (targetIds.has(value)) references.push({ path, id: value });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => scanReferenceValue(item, `${path}[${index}]`, targetIds, references));
    return;
  }
  if (!value || typeof value !== "object") return;
  Object.entries(value as Record<string, unknown>).forEach(([key, child]) => {
    if (isReferenceKey(key)) scanReferenceValue(child, path ? `${path}.${key}` : key, targetIds, references);
    else if (child && typeof child === "object") scanReferenceObject(child, path ? `${path}.${key}` : key, targetIds, references);
  });
}

function scanReferenceObject(
  value: unknown,
  path: string,
  targetIds: Set<string>,
  references: FlashcardReference[],
): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  Object.entries(value as Record<string, unknown>).forEach(([key, child]) => {
    const childPath = path ? `${path}.${key}` : key;
    if (isReferenceKey(key)) scanReferenceValue(child, childPath, targetIds, references);
    else if (child && typeof child === "object") scanReferenceObject(child, childPath, targetIds, references);
  });
}

export function findFlashcardReferences(
  sources: Record<string, unknown> | null | undefined,
  targetIds: Iterable<unknown>,
): FlashcardReference[] {
  const ids = new Set([...targetIds].filter(Boolean).map(String));
  const references: FlashcardReference[] = [];
  if (ids.size === 0) return references;
  Object.entries(sources || {}).forEach(([sourceName, source]) => {
    if (Array.isArray(source)) {
      source.forEach((item, index) => scanReferenceObject(item, `${sourceName}[${index}]`, ids, references));
    }
  });
  return references;
}

interface MigrationResult {
  migrated: boolean;
  version: number;
  snapshotKey: string | null;
  entriesUpdated?: number;
  flashcardsUpdated?: number;
  historyUpdated?: number;
  flashcardRepairs?: FlashcardRepair[];
  flashcardReferencesChecked?: number;
}

export interface MigrationOptions {
  storage?: StorageLike;
  readSessions?: (ownerId?: unknown) => Promise<StudyRecord[]>;
  replaceSessions?: (sessions: StudyRecord[]) => Promise<unknown>;
  createSnapshot?: (options: PreMigrationSnapshotOptions) => Promise<PreMigrationSnapshot>;
  restoreSnapshot?: (options: RestorePreMigrationSnapshotOptions) => Promise<RestoredPreMigrationSnapshot>;
  snapshotStore?: SnapshotStore;
  now?: unknown;
  makeFlashcardId?: (card: Record<string, unknown>, index: number) => string;
  snapshotOwnerId?: unknown;
}

async function runLocalStudyMigration({
  storage = globalThis.localStorage,
  readSessions = readAllHistorySessionsRaw,
  replaceSessions = replaceAllHistorySessionsRaw,
  createSnapshot = createPreMigrationSnapshot,
  restoreSnapshot = restorePreMigrationSnapshot,
  snapshotStore = browserSnapshotStore,
  now = () => new Date(),
  makeFlashcardId = defaultFlashcardId,
  snapshotOwnerId = "",
}: MigrationOptions = {}): Promise<MigrationResult> {
  const targetStorage = requireStorage(storage);
  if (targetStorage.getItem(LOCAL_MIGRATION_VERSION_KEY) === String(LOCAL_MIGRATION_VERSION)) {
    return { migrated: false, version: LOCAL_MIGRATION_VERSION, snapshotKey: null };
  }

  // 这是本函数唯一允许先于数据迁移发生的步骤。createSnapshot 内部失败时，
  // 下面任何一行都不会执行，因此不会出现“只迁移了一半”的状态。
  const snapshot = await createSnapshot({
    storage: targetStorage,
    readSessions,
    snapshotStore,
    now,
    ownerId: snapshotOwnerId,
  });
  const migrationAt = nowDate(now).toISOString();

  try {
    const entries = parseRecordArray(targetStorage.getItem("error-log"), storageCopy.labelMistakes);
    const flashcards = parseRecordArray(targetStorage.getItem("flashcards"), storageCopy.labelCards);
    const sessions = await readSessions();
    if (!Array.isArray(sessions)) throw new LocalStudyMigrationError(storageCopy.historyUnreadable, "invalid_local_data");

    const repairedFlashcards = repairFlashcardIds(flashcards, { makeId: makeFlashcardId });
    const changedDuplicateIds = new Set(
      repairedFlashcards.repairs.filter((repair) => repair.oldId).map((repair) => repair.oldId as string)
    );
    const references = findFlashcardReferences({ entries, flashcards, sessions }, changedDuplicateIds);

    // 重复 ID 无法从旧数据推断“它原本指向第几个重复卡片”。当前项目没有
    // 任何这类引用；若真实数据出现引用，宁可中止并保留快照，也不把关联静默
    // 指到错误卡片。正常 ID 始终不动，缺失 ID 没有可供旧数据引用的目标。
    if (references.length > 0) {
      throw new LocalStudyMigrationError(
        storageCopy.duplicateCardIds,
        "flashcard_reference_ambiguous"
      );
    }

    const migratedEntries = entries.map((entry) => withUpdatedAt(entry, migrationAt));
    const migratedFlashcards = repairedFlashcards.cards.map((card) => withUpdatedAt(card, migrationAt));
    const migratedSessions = sessions.map((session) => withUpdatedAt(session, migrationAt));

    targetStorage.setItem("error-log", JSON.stringify(migratedEntries));
    targetStorage.setItem("flashcards", JSON.stringify(migratedFlashcards));
    await replaceSessions(migratedSessions as StudyRecord[]);
    targetStorage.setItem(LOCAL_MIGRATION_VERSION_KEY, String(LOCAL_MIGRATION_VERSION));

    return {
      migrated: true,
      version: LOCAL_MIGRATION_VERSION,
      snapshotKey: snapshot.key,
      entriesUpdated: migratedEntries.filter((entry, index) => entry !== entries[index]).length,
      flashcardsUpdated: migratedFlashcards.filter((card, index) => card !== flashcards[index]).length,
      historyUpdated: migratedSessions.filter((session, index) => session !== sessions[index]).length,
      flashcardRepairs: repairedFlashcards.repairs,
      flashcardReferencesChecked: references.length,
    };
  } catch (error) {
    try {
      await restoreSnapshot({
        snapshotKey: snapshot.key,
        storage: targetStorage,
        readSessions,
        replaceSessions,
        snapshotStore,
      });
    } catch (rollbackError) {
      throw new LocalStudyMigrationError(
        storageCopy.migrationRollbackFailed,
        "migration_rollback_failed",
        rollbackError
      );
    }
    if (error instanceof LocalStudyMigrationError) throw error;
    if (error instanceof LocalStudyStorageError) {
      throw new LocalStudyMigrationError(storageCopy.migrationFailed, "migration_failed", error);
    }
    throw new LocalStudyMigrationError(storageCopy.migrationFailed, "migration_failed", error);
  }
}

export function migrateLocalStudyData(options: MigrationOptions = {}): Promise<MigrationResult> {
  const storage = requireStorage(options.storage ?? globalThis.localStorage);
  const inFlight = migrationsInFlight.get(storage);
  if (inFlight) return inFlight;

  const migration = runLocalStudyMigration({ ...options, storage });
  migrationsInFlight.set(storage, migration);
  const clearInFlight = () => {
    if (migrationsInFlight.get(storage) === migration) migrationsInFlight.delete(storage);
  };
  // 只清理“进行中”标记，不吞掉原迁移 Promise 的成功/失败结果。
  migration.then(clearInFlight, clearInFlight);
  return migration;
}

/** Remove this account's history from recovery snapshots; preserve other owners. */
export async function redactAccountMigrationSnapshots(
  ownerId: string,
  ownsLegacyData: boolean,
): Promise<string[]> {
  const imageIds = new Set<string>();
  const database = await openSnapshotDatabase();
  const rows = await requestResult<SnapshotRecord[]>(
    database.transaction(SNAPSHOT_STORE, "readonly").objectStore(SNAPSHOT_STORE).getAll()
  );
  for (const row of rows) {
    if (!ownsLegacyData && !(row.studySessions || []).some((session) => session.ownerId === ownerId)) continue;
    const next: SnapshotRecord = {
      ...row,
      localStorage: ownsLegacyData
        ? Object.fromEntries(SNAPSHOT_STORAGE_KEYS.map((key) => [key, null]))
        : row.localStorage,
      studySessions: (row.studySessions || []).filter((session) => session.ownerId !== ownerId),
    };
    if (ownsLegacyData) {
      try {
        for (const entry of JSON.parse(row.localStorage?.["error-log"] || "[]") as Array<{
          imageIds?: string[];
          imageId?: string;
        }>) {
          for (const id of entry.imageIds?.length ? entry.imageIds : entry.imageId ? [entry.imageId] : []) {
            imageIds.add(id);
          }
        }
      } catch {
        // 旧错题本 JSON 损坏时不应阻塞账号数据清理；图片清单只损失可枚举的部分。
      }
    }
    await browserSnapshotStore.put(next);
    if (globalThis.localStorage.getItem(row.id)) {
      globalThis.localStorage.setItem(row.id, JSON.stringify(snapshotMetadata(next)));
    }
  }
  return [...imageIds];
}
