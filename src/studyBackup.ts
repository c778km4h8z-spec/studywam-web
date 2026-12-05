import {
  readAllHistorySessionsRaw,
  listWrongBookImages,
  mergeLocalStudyBackupRecords,
  sessionImageIds,
  type MergeResult,
  type StudyRecord,
} from "./localStudyStorage.ts";
import { isHistoryType } from "./history.ts";
import { todayISO } from "./study/dates.ts";
import { notebookPayload, mergeNotebookVersions } from "../shared/notebooks.ts";
import type { Notebook } from "./notebooks/notebookModel.ts";
import { notebooksCopy } from "./copy/notebooks.ts";
import { backupCopy } from "./copy/backup.ts";
import { storageCopy } from "./copy/storage.ts";
import { isTeammateConversationSession } from "../shared/teammateRoster.ts";

export const STUDY_BACKUP_FORMAT = "studywam-local-backup";
export const STUDY_BACKUP_VERSION = 1;
export const MAX_BACKUP_FILE_BYTES = 160 * 1024 * 1024;

const MAX_ITEMS = 10_000;
// The manual file format keeps its existing 300-item validation budget.
// Restoring a valid file no longer trims or permanently deletes older history.
const MAX_HISTORY_ITEMS = 300;
const IMAGE_DATA_URL_PATTERN = /^data:image\/(?:jpeg|png|webp|gif);base64,[A-Za-z0-9+/=\r\n]+$/;

export class StudyBackupError extends Error {
  code: string;

  constructor(message: string, code: string = "invalid_backup") {
    super(message);
    this.name = "StudyBackupError";
    this.code = code;
  }
}

// 备份文件里的记录：形状由下面 assert* 系列函数在运行时把关，类型层只声明
// 代码按名读取的字段，其余通过索引签名原样透传。
export interface BackupRecord {
  [key: string]: unknown;
}

export interface BackupEntry extends BackupRecord {
  id: string;
  problem: string;
  dateAdded: string;
  nextReview: string;
  status: string;
  imageId?: string;
  imageIds?: string[];
}

export interface BackupFlashcard extends BackupRecord {
  id: string;
  front: string;
  back: string;
  nextReview: string;
  status: string;
}

// 备份里的历史会话和本地存储的记录同构：存储层只按名读 imageIds，
// role/displayText 的校验在 assertStudyRecords 里做，不靠类型。
export type BackupHistorySession = StudyRecord;

export interface BackupImage {
  id: string;
  createdAt: string | number | null;
  dataUrl: string;
}

export interface StudyBackupData {
  notebooks?: Notebook[];
  entries: BackupEntry[];
  flashcards: BackupFlashcard[];
  customChaptersBySubject: Record<string, string[]>;
  historySessions: BackupHistorySession[];
  images: BackupImage[];
}

export interface StudyBackup {
  format: string;
  version: number;
  exportedAt?: string;
  data: StudyBackupData;
  warnings?: { missingImageCount: number };
  [key: string]: unknown;
}

// 本地存储的读写抽象：测试会传只有三个方法的假实现，真实 localStorage 也满足。
export interface BackupStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface MergedStudyData {
  notebooks: Notebook[];
  notebooksAdded: number;
  notebooksUpdated: number;
  entries: BackupEntry[];
  flashcards: BackupFlashcard[];
  customChaptersBySubject: Record<string, string[]>;
  entriesAdded: number;
  flashcardsAdded: number;
  entriesUpdated: number;
  flashcardsUpdated: number;
}

export interface StudyBackupSummary {
  notebooks: number;
  entries: number;
  flashcards: number;
  history: number;
  images: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// 排除 null/数组/原始值后剩下的普通对象；用作 fillMissingRecordFields 的收窄守卫。
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function assertRecordArray(value: unknown, label: string, limit: number = MAX_ITEMS): void {
  if (!Array.isArray(value) || value.length > limit || value.some((item) => !isRecord(item))) {
    throw new StudyBackupError(backupCopy.invalidData(label));
  }
}

function assertIds(items: Array<{ id?: unknown }>, label: string): void {
  if (items.some((item) => typeof item.id !== "string" || !item.id || item.id.length > 200)) {
    throw new StudyBackupError(backupCopy.invalidRecords(label));
  }
}

function assertStudyRecords(
  entries: BackupEntry[],
  flashcards: BackupFlashcard[],
  historySessions: BackupHistorySession[],
): void {
  if (
    entries.some(
      (entry) =>
        typeof entry.problem !== "string" ||
        typeof entry.dateAdded !== "string" ||
        typeof entry.nextReview !== "string" ||
        typeof entry.status !== "string"
    )
  ) {
    throw new StudyBackupError(notebooksCopy.backup.invalidEntries);
  }
  if (
    flashcards.some(
      (card) =>
        typeof card.front !== "string" ||
        typeof card.back !== "string" ||
        typeof card.nextReview !== "string" ||
        typeof card.status !== "string"
    )
  ) {
    throw new StudyBackupError(backupCopy.incompleteCards);
  }
  if (
    historySessions.some(
      (session) =>
        typeof session.updatedAt !== "string" ||
        (session.historyType !== undefined && !isHistoryType(session.historyType)) ||
        (session.summaryOnly === true
          ? session.messages !== undefined && !Array.isArray(session.messages)
          : !Array.isArray(session.messages)) ||
        (Array.isArray(session.messages) && session.messages.length > 2_000) ||
        (Array.isArray(session.messages) && session.messages.some((message) => (
          !isRecord(message)
          || !["user", "assistant"].includes(message.role as string)
          || typeof message.displayText !== "string"
        )))
    )
  ) {
    throw new StudyBackupError(backupCopy.incompleteHistory);
  }
}

/** Teammates-page conversations are device-local and not part of a study backup. */
function exportableHistorySessions(historySessions: BackupHistorySession[]): BackupHistorySession[] {
  return historySessions.filter((session) => !isTeammateConversationSession(session));
}

function validateCustomChapters(value: unknown): void {
  if (!isRecord(value)) throw new StudyBackupError(backupCopy.invalidChapters);
  Object.values(value).forEach((chapters) => {
    if (
      !Array.isArray(chapters) ||
      chapters.length > 2_000 ||
      chapters.some((chapter) => typeof chapter !== "string" || chapter.length > 200)
    ) {
      throw new StudyBackupError(backupCopy.invalidChapters);
    }
  });
}

// 各字段由上面的 assert* 在运行时逐个校验过；这里把校验后的值按备份类型交给调用方。
export function validateStudyBackup(value: unknown): StudyBackup {
  if (!isRecord(value) || value.format !== STUDY_BACKUP_FORMAT) {
    throw new StudyBackupError(backupCopy.notBackup);
  }
  if (value.version !== STUDY_BACKUP_VERSION) {
    throw new StudyBackupError(backupCopy.unsupportedVersion);
  }
  if (!isRecord(value.data)) throw new StudyBackupError(backupCopy.missingData);

  const { entries, flashcards, customChaptersBySubject, historySessions, images } =
    value.data as unknown as StudyBackupData;
  assertRecordArray(entries, notebooksCopy.backup.entriesLabel);
  assertRecordArray(flashcards, backupCopy.cards);
  assertRecordArray(historySessions, backupCopy.history, MAX_HISTORY_ITEMS);
  assertRecordArray(images, backupCopy.images);
  assertIds(entries, notebooksCopy.backup.entriesLabel);
  assertIds(flashcards, backupCopy.cards);
  assertIds(historySessions, backupCopy.history);
  assertIds(images, backupCopy.images);
  assertStudyRecords(entries, flashcards, historySessions);
  validateCustomChapters(customChaptersBySubject);
  if (Object.hasOwn(value.data, "notebooks")) {
    const notebooks = value.data.notebooks;
    if (!Array.isArray(notebooks) || notebooks.some((book) => !notebookPayload(book))
      || new Set(notebooks.map((book) => book.id)).size !== notebooks.length) {
      throw new StudyBackupError(notebooksCopy.invalidBackup);
    }
  }

  images.forEach((image) => {
    if (typeof image.dataUrl !== "string" || !IMAGE_DATA_URL_PATTERN.test(image.dataUrl)) {
      throw new StudyBackupError(backupCopy.badImage);
    }
  });
  return value as StudyBackup;
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new StudyBackupError(backupCopy.imageReadFailed, "image_read_failed"));
    reader.onload = () => resolve(String(reader.result || ""));
    reader.readAsDataURL(blob);
  });
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const commaIndex = dataUrl.indexOf(",");
  const header = dataUrl.slice(0, commaIndex);
  const encoded = dataUrl.slice(commaIndex + 1);
  const mediaType = header.match(/^data:([^;]+);base64$/)?.[1];
  if (!mediaType || !mediaType.startsWith("image/")) {
    throw new StudyBackupError(backupCopy.badImage);
  }
  const binary = atob(encoded.replace(/\s/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: mediaType });
}

export async function createStudyBackup({
  entries,
  flashcards,
  customChaptersBySubject,
  historyOwnerId,
  notebooks = [],
}: {
  entries: BackupEntry[];
  flashcards: BackupFlashcard[];
  customChaptersBySubject: Record<string, string[]>;
  historyOwnerId: unknown;
  notebooks?: Notebook[];
}): Promise<StudyBackup> {
  if (!String(historyOwnerId || "").trim()) {
    throw new StudyBackupError(storageCopy.backupOwnerRequired, "owner_required");
  }
  // 手动备份是完整快照，不能复用页面列表的 30 条裁剪逻辑。
  const historySessions = exportableHistorySessions(await readAllHistorySessionsRaw(historyOwnerId));
  const imageIds = [
    ...new Set(
      [
        ...entries.flatMap((entry) => (entry.imageIds?.length ? entry.imageIds : entry.imageId ? [entry.imageId] : [])),
        ...historySessions.flatMap((session) => sessionImageIds(session)),
      ]
    ),
  ];
  const storedImages = await listWrongBookImages(historyOwnerId, imageIds);
  const images: BackupImage[] = [];
  for (const image of storedImages) {
    if (!image?.blob) continue;
    images.push({
      id: String(image.id),
      createdAt: image.createdAt || null,
      dataUrl: await readBlobAsDataUrl(image.blob),
    });
  }

  return {
    format: STUDY_BACKUP_FORMAT,
    version: STUDY_BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    data: {
      notebooks,
      entries,
      flashcards,
      customChaptersBySubject,
      historySessions: historySessions.map(({ ownerId: _ownerId, ...session }) => session),
      images,
    },
    warnings: {
      missingImageCount: Math.max(0, imageIds.length - images.length),
    },
  };
}

export function downloadStudyBackup(backup: StudyBackup): number {
  const json = JSON.stringify(backup);
  const blob = new Blob([json], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  // 文件名用本地日期，凌晨导出的备份不会带上前一天的日期。
  const date = todayISO();
  anchor.href = url;
  anchor.download = `studywam-backup-${date}.studywam.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Safari（尤其 iPad）需要等下载动作真正接管 Blob URL 后再释放。
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
  return blob.size;
}

export async function parseStudyBackupFile(file: File): Promise<StudyBackup> {
  if (!file || file.size <= 0) throw new StudyBackupError(backupCopy.chooseBackupFile);
  if (file.size > MAX_BACKUP_FILE_BYTES) {
    throw new StudyBackupError(backupCopy.fileTooLarge, "file_too_large");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    throw new StudyBackupError(backupCopy.fileCorrupt);
  }
  return validateStudyBackup(parsed);
}

/**
 * Same-id records are not interchangeable snapshots. The current device owns
 * every field it already has (including an explicit null/false/empty value),
 * while an imported backup may fill evidence that only exists on the backup.
 * This is what lets a stuck point or annotation survive a later local edit
 * without letting an older public question overwrite it.
 */
function fillMissingRecordFields(current: unknown, imported: unknown): unknown {
  if (!isPlainRecord(current) || !isPlainRecord(imported)) return current;
  let result = current;
  Object.entries(imported).forEach(([key, value]) => {
    if (Object.prototype.hasOwnProperty.call(current, key)) {
      if (isPlainRecord(current[key]) && isPlainRecord(value)) {
        const nested = fillMissingRecordFields(current[key], value);
        if (nested !== current[key]) {
          if (result === current) result = { ...current };
          result[key] = nested;
        }
      }
      return;
    }
    if (result === current) result = { ...current };
    result[key] = isPlainRecord(value)
      ? fillMissingRecordFields({}, value)
      : Array.isArray(value)
        ? [...(value as unknown[])]
        : value;
  });
  return result;
}

function mergeByIdKeepingCurrent<T extends BackupRecord>(
  current: T[],
  imported: T[],
): { merged: T[]; added: number; updated: number } {
  const merged = [...current];
  const currentById = new Map(current.map((item) => [String(item.id), item]));
  let added = 0;
  let updated = 0;
  imported.forEach((item) => {
    const existing = currentById.get(String(item.id));
    if (existing) {
      const recovered = fillMissingRecordFields(existing, item) as T;
      // Placement is a pair: an imported chapter from another book must not
      // fill the deliberately absent chapter of the current book.
      if (Object.hasOwn(existing, "notebookId") && existing.notebookId !== item.notebookId
        && !Object.hasOwn(existing, "sectionId")) delete recovered.sectionId;
      if (recovered !== existing) {
        const index = merged.findIndex((candidate) => candidate.id === item.id);
        if (index >= 0) merged[index] = recovered;
        currentById.set(String(item.id), recovered);
        updated += 1;
      }
      return;
    }
    merged.push(item);
    currentById.set(String(item.id), item);
    added += 1;
  });
  return { merged, added, updated };
}

function mergeCustomChapters(
  current: Record<string, string[]>,
  imported: Record<string, string[]>,
): Record<string, string[]> {
  const merged: Record<string, string[]> = {};
  const subjects = new Set([...Object.keys(current), ...Object.keys(imported)]);
  subjects.forEach((subject) => {
    merged[subject] = [...new Set([...(current[subject] || []), ...(imported[subject] || [])])];
  });
  return merged;
}

export function mergeStudyBackupData(
  { entries, flashcards, customChaptersBySubject, notebooks = [] }: LocalBackupCollections,
  backup: StudyBackup,
): MergedStudyData {
  const imported = backup.data;
  const mergedBooks = new Map(notebooks.map((book) => [book.id, book]));
  let notebooksAdded = 0;
  let notebooksUpdated = 0;
  for (const book of imported.notebooks || []) {
    const existing = mergedBooks.get(book.id);
    const next = existing ? mergeNotebookVersions(existing, book) : book;
    if (!existing) notebooksAdded += 1;
    else if (JSON.stringify(next) !== JSON.stringify(existing)) notebooksUpdated += 1;
    mergedBooks.set(book.id, next);
  }
  const importedBookIds = new Set((imported.notebooks || []).map((book) => book.id));
  function orphanToUnfiled<T extends BackupRecord>(item: T): T {
    // Explicit unfiled placement prevents later legacy inference from reassigning
    // an orphan. Do not accidentally attach it to an unrelated local book.
    return Object.hasOwn(item, "notebookId") && !importedBookIds.has(String(item.notebookId))
      ? { ...item, notebookId: "", sectionId: null } : item;
  }
  const mergedEntries = mergeByIdKeepingCurrent(entries, imported.entries.map(orphanToUnfiled));
  const mergedFlashcards = mergeByIdKeepingCurrent(flashcards, imported.flashcards.map(orphanToUnfiled));
  return {
    notebooks: [...mergedBooks.values()], notebooksAdded, notebooksUpdated,
    entries: mergedEntries.merged,
    flashcards: mergedFlashcards.merged,
    customChaptersBySubject: mergeCustomChapters(
      customChaptersBySubject,
      imported.customChaptersBySubject
    ),
    entriesAdded: mergedEntries.added,
    flashcardsAdded: mergedFlashcards.added,
    entriesUpdated: mergedEntries.updated,
    flashcardsUpdated: mergedFlashcards.updated,
  };
}

type LocalBackupCollections = Pick<MergedStudyData, "entries" | "flashcards" | "customChaptersBySubject"> & { notebooks?: Notebook[] };

export function persistStudyBackupLocalData(
  { entries, flashcards, customChaptersBySubject, notebooks }: LocalBackupCollections,
  storage: BackupStorage = localStorage,
): () => void {
  const values = {
    "error-log": JSON.stringify(entries),
    flashcards: JSON.stringify(flashcards),
    "custom-chapters-v2": JSON.stringify(customChaptersBySubject),
    ...(notebooks ? { "notebooks-v1": JSON.stringify(notebooks) } : {}),
  };
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, storage.getItem(key)]));

  const rollback = () => {
    Object.entries(previous).forEach(([key, value]) => {
      if (value === null) storage.removeItem(key);
      else storage.setItem(key, value);
    });
  };

  try {
    Object.entries(values).forEach(([key, value]) => storage.setItem(key, value));
  } catch {
    try {
      rollback();
    } catch {
      // 浏览器存储本身不可写时，回滚也可能失败；调用方会显示明确错误。
    }
    throw new StudyBackupError(backupCopy.storageFull, "storage_full");
  }
  return rollback;
}

export async function restoreStudyBackupRecords(
  backup: StudyBackup,
  historyOwnerId: unknown,
  { prune = true, canStoreImages = false }: { prune?: boolean; canStoreImages?: boolean } = {},
): Promise<MergeResult> {
  // Keep the durable write boundary safe even when called outside the file
  // picker/import UI. The parser already validates normal imports; this also
  // protects direct callers from attaching classroom state to another book.
  validateStudyBackup(backup);
  // Backup import is another durable wrong-book image entry point. Keep the
  // text/history merge available to every plan, but do not let an imported
  // image bundle bypass the same entitlement gate as manual saving.
  const images = canStoreImages
    ? backup.data.images.map((image) => ({
        id: image.id,
        createdAt: image.createdAt,
        blob: dataUrlToBlob(image.dataUrl),
      }))
    : [];
  return mergeLocalStudyBackupRecords({
    sessions: backup.data.historySessions,
    images,
    ownerId: historyOwnerId,
    prune,
    canStoreImages,
  });
}

export function studyBackupSummary(backup: StudyBackup): StudyBackupSummary {
  return {
    notebooks: backup.data.notebooks?.length || 0,
    entries: backup.data.entries.length,
    flashcards: backup.data.flashcards.length,
    history: backup.data.historySessions.length,
    images: backup.data.images.length,
  };
}
