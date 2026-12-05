import {
  AUTH_SESSION_ERROR_REASON,
  awaitWithAbort,
  fetchWithAuthRetry,
  type AuthFailureCallback,
  type AuthFetch,
  type AuthRetryCallback,
  type AuthSessionGetter,
} from "./auth/sessionRequest.ts";
import { mergeSyncedStuckPoint, normalizeStuckPoint } from "./study/stuckPoint.ts";
import { notebookPayload, mergeNotebookVersions, preserveNotebookPlacement } from "../shared/notebooks.ts";
import type { Notebook } from "./notebooks/notebookModel.ts";
import { inferMigratedNotebookPlacement } from "./notebooks/notebookMigration.ts";
import { cloudCopy } from "./copy/cloud.ts";
import { normalizeDiagramForbidList } from "../shared/practiceForbid.ts";
import { isNotebookStudyMode, validNotebookStudyId, preserveNotebookStudyPlacement } from "../shared/notebookStudy.ts";

export const CLOUD_SYNC_DEBOUNCE_MS = 30_000;
export const CLOUD_SYNC_MAX_ATTEMPTS = 3;
export const CLOUD_SYNC_MAX_PAYLOAD_BYTES = 100 * 1024;
// Keep the wire schema readable by cached v2 clients sharing localStorage.
export const CLOUD_SYNC_QUEUE_VERSION = 2;
export const CLOUD_SYNC_RETRY_POLICY_VERSION = 3;
export const CLOUD_SYNC_RETRY_BASE_MS = 1_000;
export const CLOUD_SYNC_RETRY_MAX_MS = 5 * 60_000;
export const CLOUD_SYNC_POLL_MS = 60_000;

const CLOUD_SYNC_QUEUE_KEY_PREFIX = "studywam-cloud-sync-queue-v1:";
const CLOUD_SYNC_RETRY_POLICY_KEY_PREFIX = "studywam-cloud-sync-retry-policy-v3:";
// 云端同步认得的历史类型。聊天是第三种（做题、讲题检查之外），
// 漏掉它会让聊天记录同步回来时被当成做题记录。
const HISTORY_SYNC_TYPES = ["solve", "explain", "chat"];
const IMAGE_METADATA_KEYS = new Set(["imageid", "imageids", "hadimage", "imagecount"]);
const IMAGE_KEY_PATTERN = /image|base64|dataurl|blob|binary|buffer|file|proofdata/i;
// These fields belong to the local learning/evidence layer. Mistake/card
// records historically used object pass-through, so keep the allowlisted
// public record shape while preventing future evidence details from leaking.
// 完整对话的 evaluation / 批注 / 时长走 P4 的对话文档，不走这条摘要通道。
// stuckPoint 仍在名单里做通用剥离，只在错题记录顶层以归一化后的形状
// 显式放行（见 toCloudRecord / mergeCloudStudyRecords）。
const LOCAL_ONLY_KEYS = new Set([
  "evaluation", "evaluations", "selfclaim", "stuckpoint", "stuckpointevidence",
  "stuckpointevidencemessageid", "annotation", "annotations", "revision",
  "revisions", "explainprocess", "activedurationms", "laststoppedat", "laststoppedmessageid",
  "cloudimagemissing", "localintegrity", "integrity", "reportcache",
  "contexttarget", "explaincontext",
]);

// 云端记录：payload 是服务端可读可写的公开摘要，形状由 stripImageFields 把关。
export interface CloudRecord {
  recordType: string;
  localId: string;
  subject: unknown;
  updatedAt: string;
  createdAt?: string | null;
  deletedAt?: string | null;
  payload: Record<string, unknown>;
}

// 本地错题/卡片/历史记录：来自 localStorage 或 IndexedDB，字段自由，按名读取。
type LocalRecord = Record<string, unknown>;

// 超限记录刻意不保留 payload，避免把大字段反复写回本地队列。
type QueuedRecord = Omit<CloudRecord, "payload"> & { payload?: Record<string, unknown> };

interface SyncQueueItem {
  key: string;
  record: QueuedRecord | null;
  attempts: number;
  status: "pending" | "permanent";
  // 失败原因来自网络错误或服务端返回，运行期不保证是字符串；原样保存即可。
  reason: unknown;
  lastError: unknown;
  lastAttemptAt: string | null;
  failureKind?: "record" | "transient";
}

interface SyncQueue {
  version: number;
  retryPolicyVersion: number;
  items: SyncQueueItem[];
  acknowledged: Record<string, unknown>;
  notebookAcknowledged: Record<string, string>;
  lastPullAt: string | null;
  lastSyncAt: string | null;
  lastError: unknown;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface ApplyRemoteRecordsContext {
  signal: AbortSignal;
  userId: string | null;
  requestVersion: number;
}

interface ApplyRemoteRecordsResult {
  localRecords?: CloudRecord[] | null;
}

type ApplyRemoteRecords = (
  records: CloudRecord[],
  context: ApplyRemoteRecordsContext,
) => Promise<ApplyRemoteRecordsResult | null>;

// createCloudStudySync 运行期持有的配置：update 分段合并，字段随时可能被替换。
interface CloudSyncRuntimeConfig {
  userId: string | null;
  accessToken: string;
  getAccessToken: (() => string) | null;
  getSession: AuthSessionGetter | null;
  onAuthFailure: AuthFailureCallback | null;
  // 旧版本没有这个回调；保留可选后未注册时按“什么都不做”处理。
  onAuthRetry?: AuthRetryCallback | null;
  enabled: boolean;
  readOnly: boolean;
  readLocalRecords: () => CloudRecord[];
  applyRemoteRecords: ApplyRemoteRecords;
}

export interface CloudSyncState {
  pendingCount: number;
  permanentCount: number;
  payloadTooLargeCount: number;
  lastSyncAt: string | null;
  lastPullAt: string | null;
  lastError: unknown;
}

function normalizedFieldKey(key: unknown): string {
  return String(key).replace(/[^a-z]/gi, "").toLowerCase();
}

// 只接受原型为 Object.prototype 或 null 的对象，排除数组、类实例和原始值。
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function textFromMessage(message: unknown): string {
  if (typeof message === "string") return message.trim();
  if (!message || typeof message !== "object") return "";
  const value = (message as { displayText?: unknown; text?: unknown; content?: unknown; value?: unknown })
    .displayText
    ?? (message as { text?: unknown }).text
    ?? (message as { content?: unknown }).content
    ?? (message as { value?: unknown }).value;
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) return value.map(textFromMessage).filter(Boolean).join("\n");
  if (isPlainObject(value)) return textFromMessage(value);
  return "";
}

function stripImageFields(value: unknown, key = ""): unknown {
  const normalizedKey = normalizedFieldKey(key);
  if (normalizedKey && LOCAL_ONLY_KEYS.has(normalizedKey)) return undefined;
  if (normalizedKey && !IMAGE_METADATA_KEYS.has(normalizedKey) && IMAGE_KEY_PATTERN.test(normalizedKey)) {
    return undefined;
  }
  if (typeof value === "string") {
    return /^data:image\/[\w.+-]+;base64,/i.test(value) ? undefined : value;
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => stripImageFields(item))
      .filter((item) => item !== undefined);
  }
  if (!isPlainObject(value)) return value;
  const result: Record<string, unknown> = {};
  Object.entries(value).forEach(([childKey, childValue]) => {
    const sanitized = stripImageFields(childValue, childKey);
    if (sanitized !== undefined) result[childKey] = sanitized;
  });
  return result;
}

function preserveLocalOnlyFields(current: unknown, next: unknown): unknown {
  if (!isPlainObject(current) || !isPlainObject(next)) return next;
  const merged: Record<string, unknown> = { ...next };
  Object.entries(current).forEach(([key, value]) => {
    const normalizedKey = normalizedFieldKey(key);
    if (LOCAL_ONLY_KEYS.has(normalizedKey)) {
      merged[key] = value;
      return;
    }
    // Keep nested local evidence too. A future field should not become
    // replaceable merely because it lives below a public object.
    if (isPlainObject(value) && isPlainObject(merged[key])) {
      merged[key] = preserveLocalOnlyFields(value, merged[key]);
    }
  });
  return merged;
}

function latestAssistantText(messages: unknown): string {
  if (!Array.isArray(messages)) return "";
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (String((message as { role?: string })?.role || "").toLowerCase() === "assistant") {
      return textFromMessage(message);
    }
  }
  return "";
}

function validTimestamp(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  return Number.isFinite(Date.parse(value)) ? value : null;
}

function timestampFor(record: unknown, fallbackNow: unknown): string {
  const source = record as LocalRecord | null | undefined;
  return (
    validTimestamp(source?.updatedAt)
    || validTimestamp(source?.dateAdded)
    || validTimestamp(source?.createdAt)
    || new Date((fallbackNow as () => Date)()).toISOString()
  );
}

function localIdFor(record: unknown): string | null {
  const id = (record as LocalRecord | null | undefined)?.id;
  return typeof id === "string" && id.trim() ? id : null;
}

export function toCloudRecord(
  recordType: unknown,
  value: unknown,
  {
    subject = (value as LocalRecord | null | undefined)?.subject ?? null,
    updatedAt,
    deletedAt = null,
    now = () => new Date(),
  }: {
    subject?: unknown;
    updatedAt?: unknown;
    deletedAt?: unknown;
    now?: unknown;
  } = {},
): CloudRecord | null {
  const localId = localIdFor(value);
  if (!localId) return null;
  const timestamp = validTimestamp(updatedAt) || timestampFor(value, now);
  let payload: Record<string, unknown>;

  if (recordType === "history") {
    const cleaned = (stripImageFields(value) || {}) as Record<string, unknown>;
    if (cleaned.summaryOnly && cleaned.cloudBody) return null;
    const question = String(cleaned.problem || cleaned.question || "").trim();
    const conclusion = latestAssistantText(cleaned.messages)
      || String(cleaned.conclusion || cleaned.finalConclusion || "").trim();
    payload = {
      question: question || cloudCopy.untitledQuestion,
      conclusion,
      subject: cleaned.subject || subject || null,
      timestamp,
      hadImage: Boolean(cleaned.hadImage || (cleaned.imageIds as unknown[] | undefined)?.length),
      historyType: HISTORY_SYNC_TYPES.includes(cleaned.historyType as string) ? cleaned.historyType : "solve",
    };
    const explanation = cleaned.historyType === "explain" && typeof cleaned.explanation === "string"
      ? cleaned.explanation.trim()
      : "";
    if (explanation) payload.explanation = explanation;
    const title = String(cleaned.title || "").trim();
    if (title) payload.title = title;
    if (cleaned.notebookId === null || validNotebookStudyId(cleaned.notebookId)) payload.notebookId = cleaned.notebookId;
    if (cleaned.studyMode === null || isNotebookStudyMode(cleaned.studyMode)) payload.studyMode = cleaned.studyMode;
    if (cleaned.errorType || cleaned.category) payload.errorType = cleaned.errorType || cleaned.category;
  } else if (recordType === "notebook") {
    const notebook = notebookPayload(value);
    if (!notebook) return null;
    payload = notebook;
  } else if (recordType === "mistake" || recordType === "flashcard") {
    payload = (stripImageFields(value) || {}) as Record<string, unknown>;
    if (recordType === "mistake") {
      payload.source = payload.source === "batch_check"
        ? "batch_check"
        : payload.source === "generated_practice" ? "generated_practice" : "manual";
      const forbid = normalizeDiagramForbidList(payload.diagramForbid);
      if (forbid) payload.diagramForbid = forbid;
      else delete payload.diagramForbid;
    }
    // 这是新设备本地显示用的标记，不能反向写入云端或同步给原设备。
    if (recordType === "mistake") delete payload.cloudImageMissing;
    if (recordType === "mistake") {
      const stuckPoint = normalizeStuckPoint((value as LocalRecord | null | undefined)?.stuckPoint);
      if (stuckPoint) payload.stuckPoint = stuckPoint;
    }
  } else {
    return null;
  }

  return {
    recordType,
    localId,
    subject: subject || null,
    updatedAt: timestamp,
    createdAt: validTimestamp((value as LocalRecord | null | undefined)?.createdAt) || timestamp,
    deletedAt: validTimestamp(deletedAt),
    payload,
  };
}

export function createCloudTombstone({
  recordType,
  localId,
  subject = null,
  updatedAt = new Date().toISOString(),
}: {
  recordType: unknown;
  localId: unknown;
  subject?: unknown;
  updatedAt?: unknown;
}): CloudRecord | null {
  if (!recordType || !localId || !validTimestamp(updatedAt)) return null;
  // 三个参数在上面已按真值校验；这里只是把“运行期已确定是字符串”告诉类型层。
  return {
    recordType,
    localId,
    subject,
    updatedAt,
    createdAt: updatedAt,
    deletedAt: updatedAt,
    payload: {},
  } as CloudRecord;
}

export function buildLocalCloudRecords({
  entries = [],
  flashcards = [],
  historySessions = [],
  notebooks = [],
  now = () => new Date(),
}: {
  entries?: LocalRecord[];
  flashcards?: LocalRecord[];
  historySessions?: LocalRecord[];
  notebooks?: Notebook[];
  now?: unknown;
} = {}): CloudRecord[] {
  return [
    ...notebooks.map((book) => toCloudRecord("notebook", book, { now })).filter((record): record is CloudRecord => record !== null),
    ...entries.map((entry) => toCloudRecord("mistake", entry, { now })).filter((record): record is CloudRecord => record !== null),
    ...flashcards.map((card) => toCloudRecord("flashcard", card, { now })).filter((record): record is CloudRecord => record !== null),
    ...historySessions.map((session) => toCloudRecord("history", session, { now })).filter((record): record is CloudRecord => record !== null),
  ];
}

function recordKey(recordType: unknown, localId: unknown): string {
  return `${recordType}:${localId}`;
}

function protectedByLocalTombstone(record: CloudRecord | null, queue: SyncQueue): boolean {
  if (!record || record.deletedAt) return false;
  const key = recordKey(record.recordType, record.localId);
  const tombstone = queue.items.find(
    (item) => item.key === key && item.record?.deletedAt && (item.status === "pending" || item.status === "permanent")
  );
  if (!tombstone) return false;
  // 本地删除尚未送达云端时，旧的云端实体不能把刚删掉的记录复活。
  // 如果云端版本确实更新得更晚，则按“较新的版本胜出”，允许它重新出现。
  return !isLater(record.updatedAt, tombstone.record?.updatedAt);
}

function isLater(incoming: unknown, current: unknown): boolean {
  const incomingTime = Date.parse(incoming as string);
  const currentTime = Date.parse(current as string);
  return Number.isFinite(incomingTime) && (!Number.isFinite(currentTime) || incomingTime > currentTime);
}

function cloudHistoryToLocalSession(record: CloudRecord, ownerId: unknown): LocalRecord {
  const payload = isPlainObject(record.payload) ? record.payload : {};
  const historyType = HISTORY_SYNC_TYPES.includes(payload.historyType as string) ? payload.historyType : "solve";
  const question = String(payload.question || cloudCopy.untitledQuestion).trim() || cloudCopy.untitledQuestion;
  const conclusion = String(payload.conclusion || "").trim();
  const explanation = historyType === "explain" && typeof payload.explanation === "string"
    ? payload.explanation.trim()
    : "";
  const title = String(payload.title || "").trim();
  const userText = historyType === "explain"
    ? cloudCopy.summaryQuestion(question, explanation)
    : cloudCopy.summaryQuestion(question, "");

  const session: LocalRecord = {
    id: record.localId,
    ownerId,
    subject: payload.subject || record.subject || "math",
    historyType,
    problem: question,
    hadImage: payload.hadImage === true,
    wrongBookEntryId: null,
    createdAt: record.createdAt || record.updatedAt,
    updatedAt: record.updatedAt,
    summaryOnly: true,
    messages: [
      { role: "user", displayText: userText, hadImage: payload.hadImage === true, imageStored: false },
      { role: "assistant", displayText: conclusion || cloudCopy.summaryOnly, hadImage: false, imageStored: false },
    ],
  };
  // 只在有值时写入，避免摘要会话出现空标题或空讲解字段。
  if (title) session.title = title;
  if (payload.notebookId === null || validNotebookStudyId(payload.notebookId)) session.notebookId = payload.notebookId;
  if (payload.studyMode === null || isNotebookStudyMode(payload.studyMode)) session.studyMode = payload.studyMode;
  if (historyType === "explain") session.explanation = explanation;
  return session;
}

export function mergeCloudStudyRecords(
  { entries = [], flashcards = [], historySessions = [], notebooks = [] }: {
    entries?: LocalRecord[];
    flashcards?: LocalRecord[];
    historySessions?: LocalRecord[];
    notebooks?: Notebook[];
  } = {},
  records: CloudRecord[] = [],
  { historyOwnerId = "local-user" }: { historyOwnerId?: unknown } = {},
): {
  entries: LocalRecord[];
  flashcards: LocalRecord[];
  historySessions: LocalRecord[];
  notebooks: Notebook[];
  changes: {
    entriesUpserted: LocalRecord[];
    flashcardsUpserted: LocalRecord[];
    historyUpserted: LocalRecord[];
    entriesDeleted: LocalRecord[];
    flashcardsDeleted: LocalRecord[];
    historyDeleted: LocalRecord[];
    notebooksUpserted: Notebook[];
    notebooksDeleted: Notebook[];
  };
} {
  const mergedEntries: LocalRecord[] = [...entries];
  const mergedFlashcards: LocalRecord[] = [...flashcards];
  const mergedHistory: LocalRecord[] = [...historySessions];
  const mergedNotebooks: Notebook[] = [...notebooks];
  const changes = {
    entriesUpserted: [] as LocalRecord[],
    flashcardsUpserted: [] as LocalRecord[],
    historyUpserted: [] as LocalRecord[],
    entriesDeleted: [] as LocalRecord[],
    flashcardsDeleted: [] as LocalRecord[],
    historyDeleted: [] as LocalRecord[],
    notebooksUpserted: [] as Notebook[],
    notebooksDeleted: [] as Notebook[],
  };

  // Books must be available before deriving placement, regardless of record/page order.
  for (const record of records) {
    if (record?.recordType !== "notebook" || !record.localId || !validTimestamp(record.updatedAt)) continue;
    const index = mergedNotebooks.findIndex((book) => book.id === record.localId);
    const current = mergedNotebooks[index];
    if (record.deletedAt) {
      if (current && isLater(record.updatedAt, current.updatedAt)) {
        mergedNotebooks.splice(index, 1);
        changes.notebooksDeleted.push({ ...current, updatedAt: record.updatedAt });
      }
      continue;
    }
    const incoming = notebookPayload({ ...record.payload, id: record.localId,
      updatedAt: record.updatedAt, createdAt: record.createdAt || record.payload?.createdAt });
    if (!incoming) continue;
    const next = current ? mergeNotebookVersions(current, incoming) : incoming;
    if (current && JSON.stringify(next) === JSON.stringify(current)) continue;
    if (index >= 0) mergedNotebooks[index] = next;
    else mergedNotebooks.push(next);
    changes.notebooksUpserted.push(next);
  }

  records.forEach((record) => {
    if (!record || !record.recordType || !record.localId || !validTimestamp(record.updatedAt)) return;
    const target: LocalRecord[] | null = record.recordType === "mistake"
      ? mergedEntries
      : record.recordType === "flashcard"
        ? mergedFlashcards
        : record.recordType === "history"
          ? mergedHistory
          : null;
    if (!target) return;

    const index = target.findIndex((item) => item.id === record.localId);
    const current = index >= 0 ? target[index] : null;
    // P4 canonical conversations must never be replaced/deleted by the old
    // summary channel (including its automatic 30-record tombstones).
    if (record.recordType === "history" && current
      && ((!current.summaryOnly && (current.messages as unknown[])?.length) || (current.cloudBody && record.deletedAt))) return;
    const needsLegacyMetadata = record.recordType === "history" && current?.summaryOnly && current.cloudBody && !current.cloudSummaryComplete;
    if (current && !needsLegacyMetadata && !isLater(record.updatedAt, current.updatedAt || current.dateAdded || current.createdAt)) return;

    if (record.deletedAt) {
      if (index < 0) return;
      // 走到这说明 index >= 0，current 一定存在。
      const existing: LocalRecord = current as LocalRecord;
      target.splice(index, 1);
      const deletedChange: LocalRecord = {
        ...existing,
        id: record.localId,
        updatedAt: record.updatedAt,
        subject: record.subject || existing.subject || null,
      };
      if (record.recordType === "mistake") changes.entriesDeleted.push(deletedChange);
      else if (record.recordType === "flashcard") changes.flashcardsDeleted.push(deletedChange);
      else changes.historyDeleted.push(deletedChange);
      return;
    }

    // The server payload is untrusted input. Apply the same local-only and
    // image-binary boundary on ingress before a new record can enter local
    // state; otherwise a cloud row could smuggle an evaluation or annotation
    // into the evidence layer.
    const cleanPayload = (stripImageFields(record.payload) || {}) as Record<string, unknown>;
    delete cleanPayload.cloudImageMissing;
    if (record.recordType === "mistake") {
      const forbid = normalizeDiagramForbidList(cleanPayload.diagramForbid);
      if (forbid) cleanPayload.diagramForbid = forbid;
      else delete cleanPayload.diagramForbid;
      if (forbid === null && current?.problem === cleanPayload.problem) {
        const localForbid = normalizeDiagramForbidList(current?.diagramForbid);
        if (localForbid) cleanPayload.diagramForbid = localForbid;
      }
    }
    const next: LocalRecord = record.recordType === "history"
      ? preserveNotebookStudyPlacement(current, { ...cloudHistoryToLocalSession(record, historyOwnerId),
        ...(current?.cloudBody ? { cloudBody: true, cloudCanonical: true, cloudSummaryComplete: true, updatedAt: current.updatedAt } : {}) })
      : {
          ...(preserveNotebookPlacement(current, preserveLocalOnlyFields(current, cleanPayload) as Record<string, unknown>)),
          ...(record.recordType === "mistake"
            ? { source: cleanPayload.source === "batch_check"
              ? "batch_check"
              : cleanPayload.source === "generated_practice" ? "generated_practice" : "manual" }
            : {}),
          id: record.localId,
          subject: record.subject || cleanPayload.subject || current?.subject || null,
          updatedAt: record.updatedAt,
          createdAt: record.createdAt || cleanPayload.createdAt || current?.createdAt || record.updatedAt,
        };
    if (record.recordType === "mistake") {
      const stuckPoint = mergeSyncedStuckPoint(current?.stuckPoint, record.payload?.stuckPoint);
      if (stuckPoint) next.stuckPoint = stuckPoint;
    }
    if (
      record.recordType === "mistake"
      && index < 0
      && (cleanPayload.imageId || Array.isArray(cleanPayload.imageIds) && (cleanPayload.imageIds as unknown[]).length > 0)
    ) {
      next.cloudImageMissing = true;
    }
    if (index >= 0) target[index] = next;
    else target.push(next);
    if (record.recordType === "mistake") changes.entriesUpserted.push(next);
    else if (record.recordType === "flashcard") changes.flashcardsUpserted.push(next);
    else changes.historyUpserted.push(next);
  });

  for (const [target, upserted] of [[mergedEntries, changes.entriesUpserted], [mergedFlashcards, changes.flashcardsUpserted]]) {
    target.forEach((item, index) => {
      const placed = inferMigratedNotebookPlacement(item, mergedNotebooks);
      if (placed === item) return;
      target[index] = placed;
      const changeIndex = upserted.findIndex((change) => change.id === item.id);
      if (changeIndex >= 0) upserted[changeIndex] = placed;
      else upserted.push(placed);
    });
  }

  return {
    entries: mergedEntries,
    flashcards: mergedFlashcards,
    historySessions: mergedHistory,
    notebooks: mergedNotebooks,
    changes,
  };
}

function approximateJsonBytes(value: unknown): number {
  const json = JSON.stringify(value);
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(json).byteLength;
  return json.length * 2;
}

function queueKey(userId: unknown): string {
  return `${CLOUD_SYNC_QUEUE_KEY_PREFIX}${encodeURIComponent(String(userId))}`;
}

function emptyQueue(): SyncQueue {
  return {
    version: CLOUD_SYNC_QUEUE_VERSION,
    retryPolicyVersion: CLOUD_SYNC_RETRY_POLICY_VERSION,
    items: [],
    acknowledged: {},
    notebookAcknowledged: {},
    lastPullAt: null,
    lastSyncAt: null,
    lastError: null,
  };
}

function readQueue(storage: StorageLike, userId: string | null): SyncQueue {
  if (!userId) return emptyQueue();
  try {
    const raw = storage.getItem(queueKey(userId));
    if (!raw) return emptyQueue();
    const parsed: Record<string, unknown> = JSON.parse(raw);
    if (![1, 2, 3].includes(Number(parsed?.version)) || !Array.isArray(parsed.items)) {
      return emptyQueue();
    }
    const retryPolicyMigrated = Number(parsed.retryPolicyVersion) >= CLOUD_SYNC_RETRY_POLICY_VERSION
      || storage.getItem(`${CLOUD_SYNC_RETRY_POLICY_KEY_PREFIX}${encodeURIComponent(userId)}`) === "3";
    const acknowledged = parsed.acknowledged && typeof parsed.acknowledged === "object"
      ? Object.fromEntries(
          Object.entries(parsed.acknowledged as Record<string, unknown>).filter(
            ([key, updatedAt]) => typeof key === "string" && validTimestamp(updatedAt)
          )
        )
      : {};
    return {
      ...emptyQueue(),
      ...parsed,
      version: CLOUD_SYNC_QUEUE_VERSION,
      retryPolicyVersion: CLOUD_SYNC_RETRY_POLICY_VERSION,
      items: (parsed.items as SyncQueueItem[]).filter((item) => item?.key).map((item) => {
        if (!retryPolicyMigrated && item.status === "permanent" && isLegacyTransientFailure(item.reason)) {
          return { ...item, status: "pending", attempts: 0, reason: null, lastError: null, failureKind: "transient" };
        }
        return item;
      }),
      acknowledged,
      notebookAcknowledged: isPlainObject(parsed.notebookAcknowledged)
        ? Object.fromEntries(Object.entries(parsed.notebookAcknowledged).filter(([, value]) => typeof value === "string")) as Record<string, string>
        : {},
    };
  } catch {
    return emptyQueue();
  }
}

function writeQueue(storage: StorageLike, userId: string | null, queue: SyncQueue): void {
  if (!userId) return;
  storage.setItem(queueKey(userId), JSON.stringify(queue));
  // Independent marker survives a cached writer that drops unknown queue
  // fields, so a historical permanent item cannot be revived every load.
  storage.setItem(`${CLOUD_SYNC_RETRY_POLICY_KEY_PREFIX}${encodeURIComponent(userId)}`, "3");
}

function stateSummary(queue: SyncQueue): CloudSyncState {
  const permanent = queue.items.filter((item) => item.status === "permanent");
  return {
    pendingCount: queue.items.filter((item) => item.status === "pending").length,
    permanentCount: permanent.length,
    payloadTooLargeCount: permanent.filter((item) => item.reason === "payload_too_large").length,
    lastSyncAt: queue.lastSyncAt,
    lastPullAt: queue.lastPullAt,
    lastError: queue.lastError,
  };
}

function enqueueRecords(queue: SyncQueue, records: CloudRecord[]): SyncQueue {
  const nextItems = new Map<string, SyncQueueItem>(queue.items.map((item) => [item.key, item]));
  records.forEach((record) => {
    if (!record?.recordType || !record.localId || !validTimestamp(record.updatedAt)) return;
    const key = recordKey(record.recordType, record.localId);
    const acknowledgedAt = queue.acknowledged?.[key];
    const notebook = record.recordType === "notebook";
    if (notebook ? queue.notebookAcknowledged[key] === notebookFingerprint(record)
      : acknowledgedAt && !isLater(record.updatedAt, acknowledgedAt)) return;
    const previous = nextItems.get(key);
    if (previous?.record?.deletedAt && !isLater(record.updatedAt, previous.record.updatedAt)) return;
    if (previous && (notebook && previous.record?.payload
      ? notebookFingerprint(previous.record as CloudRecord) === notebookFingerprint(record)
      : !isLater(record.updatedAt, previous.record?.updatedAt))) {
      // 同一版本的超限标记保留，避免每次 React 重渲染都把它重新放回待同步队列。
      return;
    }
    const tooLarge = approximateJsonBytes(record.payload || {}) > CLOUD_SYNC_MAX_PAYLOAD_BYTES;
    nextItems.set(key, {
      key,
      record: tooLarge
        ? {
            recordType: record.recordType,
            localId: record.localId,
            subject: record.subject || null,
            updatedAt: record.updatedAt,
            deletedAt: record.deletedAt || null,
          }
        : record,
      attempts: 0,
      status: tooLarge ? "permanent" : "pending",
      reason: tooLarge ? "payload_too_large" : null,
      lastError: null,
      lastAttemptAt: null,
    });
  });
  return { ...queue, items: [...nextItems.values()] };
}

function acknowledgeRecords(queue: SyncQueue, records: CloudRecord[]): SyncQueue {
  const acknowledged: Record<string, unknown> = { ...(queue.acknowledged || {}) };
  const notebookAcknowledged = { ...queue.notebookAcknowledged };
  records.forEach((record) => {
    if (!record?.recordType || !record.localId || !validTimestamp(record.updatedAt)) return;
    const key = recordKey(record.recordType, record.localId);
    const previous = acknowledged[key];
    if (!previous || isLater(record.updatedAt, previous)) acknowledged[key] = record.updatedAt;
    if (record.recordType === "notebook") notebookAcknowledged[key] = notebookFingerprint(record);
  });
  return { ...queue, acknowledged, notebookAcknowledged };
}

function notebookFingerprint(record: CloudRecord): string {
  // Notebook migration unions can change while their timestamp stays unchanged or decreases.
  return JSON.stringify([record.updatedAt, record.deletedAt || null, record.payload]);
}

function recordFingerprint(record: QueuedRecord | null): string {
  const stable = (value: unknown): unknown => Array.isArray(value) ? value.map(stable)
    : isPlainObject(value) ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])])) : value;
  return JSON.stringify(stable(record));
}

function isLegacyTransientFailure(reason: unknown): boolean {
  if (typeof reason !== "string") return false;
  // Recover only known whole-request failures. Unknown historical reasons may
  // have come from a per-record validation response and stay permanent.
  return new Set([
    "network_error", "internal_error", "database_migration_required", "cloud_sync_failed",
    "fetch_failed", "temporarily_unavailable", "Failed to fetch", "fetch failed",
    "NetworkError when attempting to fetch resource.", "Load failed", "temporarily unavailable",
  ]).has(reason);
}

// catch 分支里的错误来自 fetch / JSON 解析，形状不受控；统一按可选字段读取。
function errorCode(error: unknown): unknown {
  return ((error || {}) as { code?: unknown }).code;
}

function errorReason(error: unknown): unknown {
  return ((error || {}) as { reason?: unknown }).reason;
}

function errorMessage(error: unknown): unknown {
  return ((error || {}) as { message?: unknown }).message;
}

export function createCloudStudySync({
  storage = globalThis.localStorage,
  endpoint = "/.netlify/functions/cloud-backup",
  fetchImpl = globalThis.fetch,
  now = () => new Date(),
  debounceMs = CLOUD_SYNC_DEBOUNCE_MS,
  maxAttempts = CLOUD_SYNC_MAX_ATTEMPTS,
  retryBaseMs = CLOUD_SYNC_RETRY_BASE_MS,
  retryMaxMs = CLOUD_SYNC_RETRY_MAX_MS,
  pollMs = CLOUD_SYNC_POLL_MS,
  onStateChange,
}: {
  storage?: StorageLike;
  endpoint?: string;
  fetchImpl?: AuthFetch;
  now?: unknown;
  debounceMs?: number;
  maxAttempts?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  pollMs?: number;
  onStateChange?: (state: CloudSyncState) => void;
} = {}) {
  let config: CloudSyncRuntimeConfig = {
    userId: null,
    accessToken: "",
    getAccessToken: () => "",
    getSession: null,
    onAuthFailure: null,
    enabled: false,
    readOnly: false,
    readLocalRecords: () => [],
    applyRemoteRecords: async () => null,
  };
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<unknown> | null = null;
  let destroyed = false;
  let onlineListening = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let consecutiveFailures = 0;
  let runVersion = 0;
  let currentState = emptyQueue();
  const activeRequestControllers = new Set<AbortController>();

  const staleRunError = (): Error & { code: string } => {
    const error = new Error("stale sync run") as Error & { code: string };
    error.code = "stale_sync_run";
    return error;
  };

  const isLifecycleCancellation = (error: unknown): boolean => (
    errorCode(error) === "stale_sync_run" || errorCode(error) === "stale_account_runtime"
  );

  const isCurrentRun = (requestVersion: number, signal?: AbortSignal | null): boolean => (
    requestVersion === runVersion
    && !destroyed
    && !signal?.aborted
  );

  const assertCurrentRun = (requestVersion: number, signal?: AbortSignal | null): void => {
    if (!isCurrentRun(requestVersion, signal)) throw staleRunError();
  };

  const abortActiveRequests = (): void => {
    activeRequestControllers.forEach((controller) => controller.abort());
    activeRequestControllers.clear();
  };

  const emit = (): void => {
    void onStateChange?.(stateSummary(currentState));
  };

  const loadCurrentQueue = (): SyncQueue => {
    currentState = readQueue(storage, config.userId);
    emit();
    return currentState;
  };

  const saveCurrentQueue = (): void => {
    try {
      writeQueue(storage, config.userId, currentState);
      emit();
    } catch (error) {
      currentState.lastError = cloudCopy.queueSaveFailed;
      emit();
      throw error;
    }
  };

  const update = (nextConfig: Partial<CloudSyncRuntimeConfig> = {}): void => {
    const identityChanged = nextConfig.userId !== undefined && nextConfig.userId !== config.userId;
    const tokenChanged = nextConfig.accessToken !== undefined && nextConfig.accessToken !== config.accessToken;
    const disabled = config.enabled && nextConfig.enabled === false;
    const modeChanged = nextConfig.readOnly !== undefined && nextConfig.readOnly !== config.readOnly;
    if (identityChanged || tokenChanged || disabled || modeChanged) {
      runVersion += 1;
      abortActiveRequests();
      if (timer) clearTimeout(timer);
      timer = null;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      consecutiveFailures = 0;
      running = null;
    }
    config = { ...config, ...nextConfig };
    if (identityChanged || tokenChanged || disabled || modeChanged) {
      loadCurrentQueue();
    }
  };

  const schedule = (records?: CloudRecord[]): void => {
    if (destroyed || !config.userId) return;
    const localRecords = Array.isArray(records) ? records : config.readLocalRecords();
    // 删除墓碑必须在云备份关闭或到期只读时也先落到本地队列，否则用户
    // 之后重新开启同步时，旧云端记录可能重新出现在本机。普通记录仍遵守
    // 原来的开关和只读边界，不会在未授权时偷偷排入上传队列。
    const recordsToQueue = config.enabled && !config.readOnly
      ? localRecords
      : localRecords.filter((record) => Boolean(record?.deletedAt));
    if (recordsToQueue.length === 0) return;
    currentState = enqueueRecords(loadCurrentQueue(), recordsToQueue);
    try {
      saveCurrentQueue();
    } catch {
      // 同步队列故障不能阻塞本地学习操作；下次页面/网络事件仍会重新尝试。
    }
    if (config.enabled && !config.readOnly) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void flush();
      }, debounceMs);
    }
    emit();
  };

  const request = async (
    action: string,
    payload: Record<string, unknown> = {},
    requestConfig: CloudSyncRuntimeConfig = config,
    requestVersion: number = runVersion,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> => {
    assertCurrentRun(requestVersion, signal);
    const response = await fetchWithAuthRetry(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...payload }),
      accessToken: requestConfig.getAccessToken?.() || "",
      getSession: requestConfig.getSession ?? undefined,
      onAuthRetry: () => {
        if (isCurrentRun(requestVersion, signal)) requestConfig.onAuthRetry?.();
      },
      onAuthFailure: () => {
        if (isCurrentRun(requestVersion, signal)) requestConfig.onAuthFailure?.();
      },
      fetchImpl,
      signal,
    });
    assertCurrentRun(requestVersion, signal);
    let data: Record<string, unknown> = {};
    try {
      data = await awaitWithAbort(response.json(), signal);
    } catch {
      // 下面统一按 HTTP 状态转换成队列状态，不把原始响应抛给用户。
    }
    assertCurrentRun(requestVersion, signal);
    if (!response.ok) {
      // Error 的 message 会被构造器转成字符串，这里显式 String 保证和旧实现一致。
      const error = new Error(String(data.error || cloudCopy.requestFailed)) as Error & {
        status: number;
        reason: unknown;
      };
      error.status = response.status;
      error.reason = data.reason || "cloud_sync_failed";
      throw error;
    }
    return data;
  };

  const pull = async (
    requestConfig: CloudSyncRuntimeConfig,
    requestVersion: number,
    signal: AbortSignal,
  ): Promise<{ records: CloudRecord[]; localRecords: CloudRecord[] | null }> => {
    let offset = 0;
    let afterId: string | null = null;
    let hasMore = true;
    let latestSyncAt: string | null = null;
    const records: CloudRecord[] = [];
    while (hasMore) {
      const response = await request("pull", {
        ...(afterId ? { afterId } : {}),
        offset,
        limit: 200,
      }, requestConfig, requestVersion, signal);
      if (Array.isArray(response.records)) records.push(...(response.records as CloudRecord[]));
      latestSyncAt = (response.syncedAt as string | null) || latestSyncAt;
      hasMore = response.hasMore === true;
      const nextId = response.nextAfterId;
      if (hasMore && typeof nextId === "string") {
        if (nextId === afterId) throw new Error("cloud_sync_pagination_stalled");
        afterId = nextId;
      }
      offset = (response.nextOffset as number) ?? offset + 200;
    }

    // 删除是本地优先的：待同步墓碑送达前，不能让 pull 的旧实体记录把本地
    // 刚删除的数据重新加回来。真正更新得更晚的云端版本仍按时间规则胜出。
    assertCurrentRun(requestVersion, signal);
    const queueBeforeApply = loadCurrentQueue();
    const applicableRecords = records.filter((record) => !protectedByLocalTombstone(record, queueBeforeApply));
    const applied = applicableRecords.length
      ? await requestConfig.applyRemoteRecords(applicableRecords, {
          signal,
          userId: requestConfig.userId,
          requestVersion,
        })
      : null;
    assertCurrentRun(requestVersion, signal);
    currentState = acknowledgeRecords(loadCurrentQueue(), applicableRecords);
    if (latestSyncAt) {
      currentState.lastPullAt = latestSyncAt;
      currentState.lastSyncAt = latestSyncAt;
      currentState.lastError = null;
      saveCurrentQueue();
    }
    return { records: applicableRecords, localRecords: applied?.localRecords || null };
  };

  const push = async (
    requestConfig: CloudSyncRuntimeConfig,
    requestVersion: number,
    signal: AbortSignal,
  ): Promise<void> => {
    let queue = loadCurrentQueue();
    let lastSyncedAt: string | null = null;
    while (true) {
      const batchItems = queue.items
        .filter((item) => item.status === "pending" && item.record)
        .slice(0, 200);
      if (batchItems.length === 0) break;
      const attemptedAt = new Date((now as () => Date)()).toISOString();
      assertCurrentRun(requestVersion, signal);
      batchItems.forEach((item) => {
        item.lastAttemptAt = attemptedAt;
        item.attempts = Number(item.attempts || 0) + 1;
      });
      currentState = queue;
      saveCurrentQueue();
      try {
        const response = await request(
          "push",
          { records: batchItems.map((item) => item.record) },
          requestConfig,
          requestVersion,
          signal,
        );
        assertCurrentRun(requestVersion, signal);
        const receiptFailed = response.failed;
        const confirmedCount = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
        if (response.ok !== true || response.action !== "push" || !Array.isArray(receiptFailed)
          || !confirmedCount(response.received) || response.received !== batchItems.length
          || !confirmedCount(response.pushed) || !confirmedCount(response.skipped)
          || (response.pushed as number) + (response.skipped as number) + receiptFailed.length !== batchItems.length
          || receiptFailed.some((failure) => !isPlainObject(failure)
            || typeof failure.recordType !== "string" || typeof failure.localId !== "string"
            || typeof failure.reason !== "string" || !failure.reason
            || !batchItems.some((item) => item.key === recordKey(failure.recordType as string, failure.localId as string)))
          || new Set(receiptFailed.map((failure) => recordKey(failure.recordType, failure.localId))).size !== receiptFailed.length) {
          throw Object.assign(new Error(cloudCopy.requestFailed), { reason: "cloud_backup_write_unconfirmed" });
        }
        const failedKeys = new Map<string, unknown>(
          (receiptFailed as Array<{ recordType: string; localId: string; reason?: string }>).map(
            (failure) => [recordKey(failure.recordType, failure.localId), failure.reason || "push_failed"]
          )
        );
        const successfulRecords = batchItems
          .filter((item) => !failedKeys.has(item.key))
          .map((item) => item.record as CloudRecord);
        queue = acknowledgeRecords(loadCurrentQueue(), successfulRecords);
        queue.items = queue.items.filter((item) => {
          const reason = failedKeys.get(item.key);
          if (!batchItems.some((batchItem) => batchItem.key === item.key
            && recordFingerprint(batchItem.record) === recordFingerprint(item.record))) return true;
          if (reason) {
            item.status = "permanent";
            item.reason = reason;
            item.lastError = reason;
            item.failureKind = "record";
            return true;
          }
          return false;
        });
        lastSyncedAt = (response.syncedAt as string | null) || lastSyncedAt;
        queue.lastError = failedKeys.size ? cloudCopy.someFailed : null;
        currentState = queue;
        saveCurrentQueue();
        consecutiveFailures = 0;
        queue = currentState;
      } catch (error) {
        if (!isCurrentRun(requestVersion, signal) || isLifecycleCancellation(error)) {
          throw staleRunError();
        }
        const failureMessage = errorReason(error) || errorMessage(error) || "push_failed";
        queue = loadCurrentQueue();
        queue.items.forEach((item) => {
          if (!batchItems.some((sent) => sent.key === item.key
            && recordFingerprint(sent.record) === recordFingerprint(item.record))) return;
          item.lastError = failureMessage;
          item.failureKind = "transient";
        });
        queue.lastError = errorReason(error) || cloudCopy.unavailable;
        currentState = queue;
        saveCurrentQueue();
        throw error;
      }
    }
    if (lastSyncedAt) {
      currentState.lastSyncAt = lastSyncedAt;
      saveCurrentQueue();
    }
  };

  const flush = async (): Promise<unknown> => {
    if (destroyed || !config.enabled || !config.userId || (typeof navigator !== "undefined" && navigator.onLine === false)) {
      return;
    }
    if (running) return running;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    const requestConfig = config;
    const requestVersion = runVersion;
    const runController = new AbortController();
    const runSignal = runController.signal;
    activeRequestControllers.add(runController);
    // finally 里要比较 running 与本次 run；IIFE 先定义后赋值，运行期比较永远晚于赋值。
    let run!: Promise<unknown>;
    run = (async () => {
      try {
        const pulled = await pull(requestConfig, requestVersion, runSignal);
        assertCurrentRun(requestVersion, runSignal);
        currentState = requestConfig.readOnly
          ? loadCurrentQueue()
          : enqueueRecords(loadCurrentQueue(), pulled.localRecords || config.readLocalRecords());
        saveCurrentQueue();
        if (!requestConfig.readOnly) await push(requestConfig, requestVersion, runSignal);
        consecutiveFailures = 0;
      } catch (error) {
        if (isLifecycleCancellation(error)) return;
        if (!isCurrentRun(requestVersion, runSignal)) return;
        currentState.lastError = errorReason(error) || errorMessage(error) || cloudCopy.unavailable;
        try {
          saveCurrentQueue();
        } catch {
          emit();
        }
        consecutiveFailures += 1;
        const status = (error as { status?: number } | null)?.status;
        if (errorReason(error) !== AUTH_SESSION_ERROR_REASON && status !== 401 && status !== 403) {
          const delay = Math.min(retryMaxMs, retryBaseMs * 2 ** Math.min(consecutiveFailures - 1, Math.max(maxAttempts, 10)));
          retryTimer = setTimeout(() => { retryTimer = null; void flush(); }, Math.max(1, delay));
        }
      } finally {
        activeRequestControllers.delete(runController);
        if (running === run) running = null;
        if (isCurrentRun(requestVersion, runSignal)) emit();
      }
    })();
    running = run;
    return running;
  };

  // status 不依赖本地开关：用户暂停自动同步后，备份页仍然需要能显示云端
  // 已保存的数量和最后同步时间。真正的可用性仍由服务端再次判断。
  const getStatus = async (): Promise<Record<string, unknown> | null> => {
    if (destroyed || !config.userId) return null;
    const requestConfig = config;
    const requestVersion = runVersion;
    const requestController = new AbortController();
    activeRequestControllers.add(requestController);
    try {
      return await request("status", {}, requestConfig, requestVersion, requestController.signal);
    } finally {
      activeRequestControllers.delete(requestController);
    }
  };

  const retryFailed = (): number => {
    if (destroyed || !config.userId) return 0;
    const queue = loadCurrentQueue();
    let retriedCount = 0;
    queue.items.forEach((item) => {
      if (item.status !== "permanent" || item.reason === "payload_too_large") return;
      item.status = "pending";
      item.reason = null;
      item.attempts = 0;
      item.lastError = null;
      retriedCount += 1;
    });
    if (retriedCount > 0) saveCurrentQueue();
    return retriedCount;
  };

  const handleOnline = (): void => {
    void flush();
  };

  const handleForeground = (): void => {
    if (typeof document === "undefined" || document.visibilityState !== "hidden") void flush();
  };

  const schedulePoll = (): void => {
    if (destroyed || !onlineListening || pollMs <= 0) return;
    pollTimer = setTimeout(() => {
      pollTimer = null;
      handleForeground();
      schedulePoll();
    }, pollMs);
  };

  const start = async (): Promise<unknown> => {
    if (destroyed) return undefined;
    if (typeof window !== "undefined" && !onlineListening) {
      window.addEventListener("online", handleOnline);
      window.addEventListener("pageshow", handleForeground);
      if (typeof document !== "undefined") document.addEventListener("visibilitychange", handleForeground);
      onlineListening = true;
      schedulePoll();
    }
    loadCurrentQueue();
    // Persist the one-time migration before a request may fail or be suspended.
    saveCurrentQueue();
    return flush();
  };

  const stop = (): void => {
    runVersion += 1;
    abortActiveRequests();
    running = null;
    if (timer) clearTimeout(timer);
    timer = null;
    if (retryTimer) clearTimeout(retryTimer);
    if (pollTimer) clearTimeout(pollTimer);
    retryTimer = null;
    pollTimer = null;
    consecutiveFailures = 0;
    if (typeof window !== "undefined" && onlineListening) {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("pageshow", handleForeground);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", handleForeground);
      onlineListening = false;
    }
    currentState = emptyQueue();
    emit();
  };

  const destroy = (): void => {
    if (destroyed) return;
    stop();
    destroyed = true;
  };

  return {
    update,
    schedule,
    flush,
    getStatus,
    retryFailed,
    start,
    stop,
    destroy,
    getState: (): CloudSyncState => stateSummary(currentState),
  };
}
