// Frozen verbatim merge/serialization portion of src/cloudStudySync.ts at 8732a75.
// Only import paths changed. Tests exercise the actual pre-notebook client contract.
import {
  AUTH_SESSION_ERROR_REASON,
  awaitWithAbort,
  fetchWithAuthRetry,
  type AuthFailureCallback,
  type AuthFetch,
  type AuthRetryCallback,
  type AuthSessionGetter,
} from "../../src/auth/sessionRequest.ts";
import { mergeSyncedStuckPoint, normalizeStuckPoint } from "../../src/study/stuckPoint.ts";

export const CLOUD_SYNC_DEBOUNCE_MS = 30_000;
export const CLOUD_SYNC_MAX_ATTEMPTS = 3;
export const CLOUD_SYNC_MAX_PAYLOAD_BYTES = 100 * 1024;
export const CLOUD_SYNC_QUEUE_VERSION = 2;

const CLOUD_SYNC_QUEUE_KEY_PREFIX = "studywam-cloud-sync-queue-v1:";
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
  "revisions", "activedurationms", "laststoppedat", "laststoppedmessageid",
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
}

interface SyncQueue {
  version: number;
  items: SyncQueueItem[];
  acknowledged: Record<string, unknown>;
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
    const question = String(cleaned.problem || cleaned.question || "").trim();
    const conclusion = latestAssistantText(cleaned.messages)
      || String(cleaned.conclusion || cleaned.finalConclusion || "").trim();
    payload = {
      question: question || "未命名题目",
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
    if (cleaned.errorType || cleaned.category) payload.errorType = cleaned.errorType || cleaned.category;
  } else if (recordType === "mistake" || recordType === "flashcard") {
    payload = (stripImageFields(value) || {}) as Record<string, unknown>;
    if (recordType === "mistake") {
      payload.source = payload.source === "batch_check" ? "batch_check" : "manual";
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
  now = () => new Date(),
}: {
  entries?: LocalRecord[];
  flashcards?: LocalRecord[];
  historySessions?: LocalRecord[];
  now?: unknown;
} = {}): CloudRecord[] {
  return [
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
  const question = String(payload.question || "未命名题目").trim() || "未命名题目";
  const conclusion = String(payload.conclusion || "").trim();
  const explanation = historyType === "explain" && typeof payload.explanation === "string"
    ? payload.explanation.trim()
    : "";
  const title = String(payload.title || "").trim();
  const userText = historyType === "explain"
    ? `题目：${question}${explanation ? `\n\n我的讲解：${explanation}` : ""}`
    : `题目：${question}`;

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
      { role: "assistant", displayText: conclusion || "这条记录只保留了云端备份摘要。", hadImage: false, imageStored: false },
    ],
  };
  // 只在有值时写入，避免摘要会话出现空标题或空讲解字段。
  if (title) session.title = title;
  if (historyType === "explain") session.explanation = explanation;
  return session;
}

export function mergeCloudStudyRecords(
  { entries = [], flashcards = [], historySessions = [] }: {
    entries?: LocalRecord[];
    flashcards?: LocalRecord[];
    historySessions?: LocalRecord[];
  } = {},
  records: CloudRecord[] = [],
  { historyOwnerId = "local-user" }: { historyOwnerId?: unknown } = {},
): {
  entries: LocalRecord[];
  flashcards: LocalRecord[];
  historySessions: LocalRecord[];
  changes: {
    entriesUpserted: LocalRecord[];
    flashcardsUpserted: LocalRecord[];
    historyUpserted: LocalRecord[];
    entriesDeleted: LocalRecord[];
    flashcardsDeleted: LocalRecord[];
    historyDeleted: LocalRecord[];
  };
} {
  const mergedEntries: LocalRecord[] = [...entries];
  const mergedFlashcards: LocalRecord[] = [...flashcards];
  const mergedHistory: LocalRecord[] = [...historySessions];
  const changes = {
    entriesUpserted: [] as LocalRecord[],
    flashcardsUpserted: [] as LocalRecord[],
    historyUpserted: [] as LocalRecord[],
    entriesDeleted: [] as LocalRecord[],
    flashcardsDeleted: [] as LocalRecord[],
    historyDeleted: [] as LocalRecord[],
  };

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
    if (record.recordType === "history" && current && !current.summaryOnly && (current.messages as unknown[])?.length) return;
    if (current && !isLater(record.updatedAt, current.updatedAt || current.dateAdded || current.createdAt)) return;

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
    const next: LocalRecord = record.recordType === "history"
      ? cloudHistoryToLocalSession(record, historyOwnerId)
      : {
          ...(preserveLocalOnlyFields(current, cleanPayload) as Record<string, unknown>),
          ...(record.recordType === "mistake"
            ? { source: cleanPayload.source === "batch_check" ? "batch_check" : "manual" }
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

  return {
    entries: mergedEntries,
    flashcards: mergedFlashcards,
    historySessions: mergedHistory,
    changes,
  };
}
