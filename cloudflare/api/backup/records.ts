import { notebookPayload, mergeNotebookAwarePush } from "../../../shared/notebooks.ts";
import { notebookServerCopy } from "../../../shared/copy/notebooks.ts";
import { isNotebookStudyMode, validNotebookStudyId } from "../../../shared/notebookStudy.ts";

import { cloudServerCopy } from "../../../shared/copy/serverCloud.ts";
export const CLOUD_BACKUP_RECORD_TYPES = ["mistake", "flashcard", "history", "notebook"];

const RECORD_TYPE_SET = new Set(CLOUD_BACKUP_RECORD_TYPES);
export const MAX_PUSH_RECORDS = 200;
export const DEFAULT_PULL_LIMIT = 200;
export const MAX_PULL_LIMIT = 200;
const MAX_LOCAL_ID_LENGTH = 256;
const MAX_SUBJECT_LENGTH = 80;
const MAX_PAYLOAD_BYTES = 100 * 1024;
const IMAGE_DATA_URL_PATTERN = /data:image\/[\w.+-]+;base64,/i;
const IMAGE_FIELD_NAMES = new Set([
  "image",
  "images",
  "imagedata",
  "image_data",
  "imageurl",
  "image_url",
  "dataurl",
  "data_url",
  "base64",
  "blob",
  "blobs",
  "file",
  "files",
  "proofdataurl",
  "proof_data_url",
  "bytes",
  "binary",
  "buffer",
]);

const HISTORY_QUESTION_FIELDS = ["question", "problem", "questionText", "prompt"];
const HISTORY_CONCLUSION_FIELDS = [
  "conclusion",
  "finalConclusion",
  "finalAnswer",
  "answer",
  "result",
];
const HISTORY_EXPLANATION_FIELDS = ["explanation"];
const HISTORY_ERROR_FIELDS = ["errorType", "error_type", "category", "mistakeType"];
const HISTORY_SUBJECT_FIELDS = ["subject"];
const HISTORY_TIMESTAMP_FIELDS = [
  "timestamp",
  "createdAt",
  "created_at",
  "updatedAt",
  "updated_at",
];

export class HttpError extends Error {
  statusCode: number;
  reason: string;
  constructor(statusCode: number, message: string, reason: string) {
    super(message);
    this.statusCode = statusCode;
    this.reason = reason;
  }
}

function field(record: Record<string, any>, ...names: string[]) {
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(record, name)) return record[name];
  }
  return undefined;
}

function isPlainObject(value: any): value is Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isImageField(name: unknown) {
  return IMAGE_FIELD_NAMES.has(String(name).trim().toLowerCase());
}

function looksLikeImageObject(value: Record<string, any>) {
  if (!isPlainObject(value)) return false;
  const type = value.mimeType || value.contentType || value.type;
  if (typeof type !== "string" || !type.toLowerCase().startsWith("image/")) return false;
  return Object.prototype.hasOwnProperty.call(value, "data")
    || Object.prototype.hasOwnProperty.call(value, "bytes")
    || Object.prototype.hasOwnProperty.call(value, "buffer");
}

// This is deliberately recursive: a data URL hidden inside an arbitrary
// nested payload must not reach JSONB. imageIds are metadata and are retained
// so the UI can know that the original device had an image.
export function stripImageFields(value: any, key = ""): any {
  if (key && isImageField(key)) return undefined;
  if (typeof value === "string") {
    return IMAGE_DATA_URL_PATTERN.test(value) ? undefined : value;
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => stripImageFields(item))
      .filter((item) => item !== undefined);
  }
  if (!isPlainObject(value)) return value;
  if (looksLikeImageObject(value)) return undefined;

  const result: Record<string, any> = {};
  for (const [childKey, childValue] of Object.entries(value)) {
    const sanitized = stripImageFields(childValue, childKey);
    if (sanitized !== undefined) result[childKey] = sanitized;
  }
  return result;
}

function textFromValue(value: any): string | null {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) {
    const text = value.map(textFromValue).filter(Boolean).join("\n");
    return text || null;
  }
  if (isPlainObject(value)) {
    return textFromValue(value.text ?? value.content ?? value.value);
  }
  return null;
}

function firstText(payload: Record<string, any>, keys: string[]) {
  for (const key of keys) {
    const text = textFromValue(payload[key]);
    if (text) return text;
  }
  return null;
}

function lastAssistantText(messages: any[]) {
  if (!Array.isArray(messages)) return null;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!isPlainObject(message)) continue;
    const role = String(message.role || message.author || "").toLowerCase();
    if (role === "assistant" || role === "model") {
      return textFromValue(message.content ?? message.text);
    }
  }
  return null;
}

function historySummaryPayload(payload: Record<string, any>) {
  const cleaned = stripImageFields(payload) || {};
  const summary: Record<string, any> = {};
  const title = firstText(cleaned, ["title"]);
  if (title) summary.title = title;

  const question = firstText(cleaned, HISTORY_QUESTION_FIELDS);
  if (question) summary.question = question;

  const conclusion = firstText(cleaned, HISTORY_CONCLUSION_FIELDS)
    || lastAssistantText(cleaned.messages);
  if (conclusion) summary.conclusion = conclusion;

  // 用户自己的讲解只属于 explain 历史；作为独立文字字段保存，避免把
  // 原始 messages 或其中的图片数据带到云端。空值不写入，旧 payload 仍兼容。
  if (cleaned.historyType === "explain") {
    const explanation = firstText(cleaned, HISTORY_EXPLANATION_FIELDS);
    if (explanation) summary.explanation = explanation;
  }

  const errorType = firstText(cleaned, HISTORY_ERROR_FIELDS);
  if (errorType) summary.errorType = errorType;

  const subject = firstText(cleaned, HISTORY_SUBJECT_FIELDS);
  if (subject) summary.subject = subject;

  const timestamp = firstText(cleaned, HISTORY_TIMESTAMP_FIELDS);
  if (timestamp) summary.timestamp = timestamp;

  // 历史记录在云端只保存摘要，但仍需保留做题/讲题分类，换设备恢复后才能
  // 放回正确的历史分组。未知值不写入，旧记录继续按做题历史兼容。
  if (["solve", "explain", "chat"].includes(cleaned.historyType)) {
    summary.historyType = cleaned.historyType;
  }
  if (cleaned.notebookId === null || validNotebookStudyId(cleaned.notebookId)) summary.notebookId = cleaned.notebookId;
  if (cleaned.studyMode === null || isNotebookStudyMode(cleaned.studyMode)) summary.studyMode = cleaned.studyMode;

  const imageIds = cleaned.imageIds;
  const hadImage = cleaned.hadImage === true
    || cleaned.had_image === true
    || (Array.isArray(imageIds) && imageIds.length > 0);
  if (hadImage) summary.hadImage = true;

  return summary;
}

export function sanitizeRecordPayload(recordType: string, payload: unknown): Record<string, any> {
  if (!isPlainObject(payload)) {
    throw new HttpError(400, cloudServerCopy.recordContentInvalid, "invalid_payload");
  }
  const sanitized = recordType === "history"
    ? historySummaryPayload(payload)
    : recordType === "notebook" ? notebookPayload(payload) : stripImageFields(payload);
  if (!isPlainObject(sanitized)) {
    throw new HttpError(400, recordType === "notebook" ? notebookServerCopy.invalidPayload : cloudServerCopy.recordContentInvalid, "invalid_payload");
  }
  return sanitized;
}

export function isoTimestamp(value: any, fieldName: string, { required = false } = {}) {
  if (value === undefined || value === null || value === "") {
    if (required) {
      throw new HttpError(400, cloudServerCopy.fieldMissing(fieldName), "missing_timestamp");
    }
    return null;
  }
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new HttpError(400, cloudServerCopy.fieldFormatInvalid(fieldName), "invalid_timestamp");
  }
  return date.toISOString();
}

function optionalText(value: unknown, fieldName: string, maxLength: number) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") {
    throw new HttpError(400, cloudServerCopy.fieldFormatInvalid(fieldName), "invalid_record");
  }
  const text = value.trim();
  if (text.length > maxLength) {
    throw new HttpError(400, cloudServerCopy.fieldTooLong(fieldName), "invalid_record");
  }
  return text || null;
}

export function normalizePushRecord(record: unknown) {
  if (!isPlainObject(record)) {
    throw new HttpError(400, cloudServerCopy.recordFormatInvalid, "invalid_record");
  }

  const recordTypeValue = field(record, "recordType", "record_type");
  const recordType = typeof recordTypeValue === "string"
    ? recordTypeValue.trim().toLowerCase()
    : "";
  if (!RECORD_TYPE_SET.has(recordType)) {
    throw new HttpError(400, cloudServerCopy.recordTypeUnsupported, "invalid_record_type");
  }

  const localIdValue = field(record, "localId", "local_id");
  const localId = optionalText(localIdValue, cloudServerCopy.localIdLabel, MAX_LOCAL_ID_LENGTH);
  if (!localId) throw new HttpError(400, cloudServerCopy.localIdMissing, "missing_local_id");

  const subjectValue = field(record, "subject");
  const subjectProvided = subjectValue !== undefined;
  const subject = optionalText(subjectValue, cloudServerCopy.subjectLabel, MAX_SUBJECT_LENGTH);
  const updatedAt = isoTimestamp(field(record, "updatedAt", "updated_at"), cloudServerCopy.updatedAtLabel, {
    required: true,
  });
  const createdAt = isoTimestamp(field(record, "createdAt", "created_at"), cloudServerCopy.createdAtLabel);
  const deletedAt = isoTimestamp(field(record, "deletedAt", "deleted_at"), cloudServerCopy.deletedAtLabel);
  let payload = recordType === "notebook" && deletedAt ? {} : sanitizeRecordPayload(recordType, field(record, "payload"));
  if (recordType === "notebook" && !deletedAt) {
    if (payload.id !== localId) throw new HttpError(400, notebookServerCopy.invalidPayload, "invalid_payload");
    payload = { ...payload, updatedAt, createdAt: createdAt || payload.createdAt };
  }

  if (recordType === "history") {
    payload = { ...payload };
    if (!payload.subject && subject) payload.subject = subject;
    if (!payload.timestamp) payload.timestamp = updatedAt;
  }

  const payloadBytes = new TextEncoder().encode(JSON.stringify(payload)).byteLength;
  if (payloadBytes > MAX_PAYLOAD_BYTES) {
    throw new HttpError(413, cloudServerCopy.recordTooLong, "payload_too_large");
  }

  return {
    recordType,
    localId,
    subject,
    subjectProvided,
    payload,
    updatedAt,
    createdAt,
    deletedAt,
  };
}

export function normalizePushBatch(rawRecords: unknown[]) {
  const records = [];
  const failed = [];
  const action = "push";
  for (const rawRecord of rawRecords) {
    try {
      records.push(normalizePushRecord(rawRecord));
    } catch (error: any) {
      if (!(error instanceof HttpError) || !isPlainObject(rawRecord)) throw error;
      const recordTypeValue = field(rawRecord as Record<string, any>, "recordType", "record_type");
      const localIdValue = field(rawRecord as Record<string, any>, "localId", "local_id");
      if (typeof recordTypeValue !== "string" || typeof localIdValue !== "string" || !localIdValue.trim()) throw error;
      failed.push({
        recordType: recordTypeValue,
        localId: localIdValue,
        reason: error.reason,
      });
    }
  }
  return { records, failed };
}

export function recordKey(recordType: string, localId: string) {
  return `${recordType}:${localId}`;
}

export function isLater(incomingUpdatedAt: string | null, currentUpdatedAt: string | null) {
  const incomingTime = Date.parse(incomingUpdatedAt || "");
  const currentTime = Date.parse(currentUpdatedAt || "");
  return Number.isFinite(incomingTime)
    && (!Number.isFinite(currentTime) || incomingTime > currentTime);
}

export function deduplicateRecords(records: ReturnType<typeof normalizePushRecord>[]) {
  const latest = new Map();
  for (const record of records) {
    const key = recordKey(record.recordType, record.localId);
    const previous = latest.get(key);
    if (previous && record.recordType === "notebook") {
      const merged = mergeNotebookAwarePush(record, { payload: previous.payload,
        updated_at: previous.updatedAt, deleted_at: previous.deletedAt });
      if (merged) latest.set(key, merged);
      continue;
    }
    if (!previous || isLater(record.updatedAt, previous.updatedAt)) latest.set(key, record);
  }
  return [...latest.values()];
}

export function positiveInteger(value: unknown, fieldName: string, defaultValue: number, maxValue = Number.MAX_SAFE_INTEGER) {
  if (value === undefined || value === null || value === "") return defaultValue;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0 || number > maxValue) {
    throw new HttpError(400, cloudServerCopy.fieldFormatInvalid(fieldName), "invalid_pagination");
  }
  return number;
}

export function publicRecord(row: Record<string, any>) {
  return {
    id: row.id,
    recordType: row.record_type,
    localId: row.local_id,
    subject: row.subject,
    payload: row.payload,
    deletedAt: row.deleted_at,
    updatedAt: row.updated_at,
    createdAt: row.created_at,
  };
}
