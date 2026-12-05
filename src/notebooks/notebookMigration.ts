import { ACCOUNT_LOCAL_STORAGE_KEYS as KEYS, createAccountStorageAdapter } from "../account/localAccountStorage.ts";
import { notebooksCopy } from "../copy/notebooks.ts";
import {
  leastUsedNotebookCover,
  MIGRATED_NOTEBOOK_TIMESTAMP,
  migratedNotebookId,
  migratedSectionId,
} from "./notebookModel.ts";
import type { Notebook, NotebookPlacement } from "./notebookModel.ts";
import { parseNotebooks } from "./notebookStore.ts";
import type { NotebookStorage } from "./notebookStore.ts";
import { OTHER_TERM, SUBJECT_LABELS, UNCLASSIFIED_TOPIC } from "../study/subjects.ts";

type LegacyContent = NotebookPlacement & {
  id: string;
  subject?: unknown;
  chapter?: unknown;
  chapterDetail?: unknown;
  updatedAt?: unknown;
};
type SubjectKey = keyof typeof notebooksCopy.subjectNames;
const SUBJECT_KEYS = Object.keys(notebooksCopy.subjectNames) as SubjectKey[];
const trimmed = (value: unknown) => typeof value === "string" ? value.trim() : "";

function subjectKey(value: unknown): SubjectKey {
  const subject = trimmed(value);
  if (!subject) return "math";
  // 存进数据的学科是中文标签（SUBJECT_LABELS），与界面语言无关；显示名也认，兼容手填的名字。
  return SUBJECT_KEYS.find((key) => key === subject || SUBJECT_LABELS[key] === subject || notebooksCopy.subjectNames[key] === subject) ?? "general";
}

function chapterName(content: LegacyContent): string {
  const chapter = trimmed(content.chapter);
  const name = chapter === OTHER_TERM ? trimmed(content.chapterDetail) : chapter;
  return name === UNCLASSIFIED_TOPIC || name === OTHER_TERM ? "" : name;
}

/** Infer only unknown placement, never replace an explicit move or null section. */
export function inferMigratedNotebookPlacement<T extends Record<string, unknown>>(item: T, notebooks: readonly Notebook[]): T {
  if (Object.hasOwn(item, "notebookId")) return item;
  const book = notebooks.find((candidate) => candidate.id === migratedNotebookId(subjectKey(item.subject)));
  if (!book) return item;
  const name = chapterName({ id: String(item.id || ""), chapter: item.chapter, chapterDetail: item.chapterDetail });
  const sectionId = name ? migratedSectionId(book.id, name) : null;
  const section = book.sections.find((candidate) => candidate.id === sectionId);
  return { ...item, notebookId: book.id,
    ...(!Object.hasOwn(item, "sectionId") && section ? { sectionId: section.id } : {}) };
}

export function buildNotebookMigration<E extends LegacyContent, C extends LegacyContent>({
  entries, flashcards, customChaptersBySubject = {}, notebooks = [], migrationComplete = false,
}: {
  entries: E[];
  flashcards: C[];
  customChaptersBySubject?: Record<string, readonly unknown[]>;
  notebooks?: Notebook[];
  migrationComplete?: boolean;
  now?: string;
}): { migrated: boolean; notebooks: Notebook[]; entries: (E & NotebookPlacement)[]; flashcards: (C & NotebookPlacement)[] } {
  if (migrationComplete || notebooks.length) return { migrated: false, notebooks, entries, flashcards };
  const content = [...entries, ...flashcards];
  const migratedBooks: Notebook[] = [];
  for (const key of SUBJECT_KEYS) {
    const subjectContent = content.filter((item) => subjectKey(item.subject) === key);
    if (!subjectContent.length) continue;
    const names = new Set(subjectContent.map(chapterName).filter(Boolean));
    for (const [customSubject, chapters] of Object.entries(customChaptersBySubject)) {
      if (subjectKey(customSubject) !== key) continue;
      for (const chapter of chapters) {
        const name = chapterName({ id: "", chapter });
        if (name) names.add(name);
      }
    }
    const id = migratedNotebookId(key);
    // Sorting by code units makes ordering and cover choice stable across devices.
    const sortedNames = [...names].sort();
    migratedBooks.push({
      id, name: notebooksCopy.subjectNames[key], cover: leastUsedNotebookCover(migratedBooks),
      sections: sortedNames.map((name, sortOrder) => ({ id: migratedSectionId(id, name), name, sortOrder })),
      sortOrder: migratedBooks.length,
      createdAt: MIGRATED_NOTEBOOK_TIMESTAMP,
      updatedAt: MIGRATED_NOTEBOOK_TIMESTAMP,
    });
  }
  function place<T extends LegacyContent>(item: T): T {
    if (Object.hasOwn(item, "notebookId")) return item;
    const notebookId = migratedNotebookId(subjectKey(item.subject));
    const name = chapterName(item);
    return {
      ...item, notebookId, ...(!Object.hasOwn(item, "sectionId") && name ? { sectionId: migratedSectionId(notebookId, name) } : {}),
    };
  }
  return { migrated: true, notebooks: migratedBooks, entries: entries.map(place), flashcards: flashcards.map(place) };
}

export class NotebookMigrationError extends Error {
  readonly code: "save_failed" | "recovery_failed" | "invalid_data";
  constructor(code: NotebookMigrationError["code"], cause: unknown) {
    super(notebooksCopy.migrationError, { cause });
    this.name = "NotebookMigrationError";
    this.code = code;
  }
}

const TRANSACTION_KEYS = [KEYS.entries, KEYS.flashcards, KEYS.notebooks, KEYS.notebookMigration] as const;
type Snapshot = Record<typeof TRANSACTION_KEYS[number], string | null>;

function restoreSnapshot(account: NotebookStorage, snapshot: Snapshot): void {
  for (const key of TRANSACTION_KEYS) {
    const value = snapshot[key];
    if (account.getItem(key) === value) continue;
    if (value === null) account.removeItem(key);
    else account.setItem(key, value);
  }
}

/** A journal makes an interrupted multi-key write recoverable before the next read. */
export function recoverNotebookMigration(ownerId: string, storage: NotebookStorage = localStorage): void {
  const account = createAccountStorageAdapter(ownerId, storage);
  try {
    const pending = account.getItem(KEYS.notebookMigrationPending);
    if (pending === null) return;
    if (account.getItem(KEYS.notebookMigration) !== "1") {
      const snapshot: unknown = JSON.parse(pending);
      if (!snapshot || typeof snapshot !== "object" || TRANSACTION_KEYS.some((key) =>
        !(key in snapshot) || ((snapshot as Snapshot)[key] !== null && typeof (snapshot as Snapshot)[key] !== "string"))) {
        throw new Error("notebook_migration_journal_invalid");
      }
      restoreSnapshot(account, snapshot as Snapshot);
    }
    account.removeItem(KEYS.notebookMigrationPending);
  } catch (error) {
    throw new NotebookMigrationError("recovery_failed", error);
  }
}

function parseContent(raw: string | null): LegacyContent[] {
  const value: unknown = raw === null ? [] : JSON.parse(raw);
  if (!Array.isArray(value) || value.some((item: unknown) => !item || typeof item !== "object"
    || !("id" in item) || typeof item.id !== "string")) throw new Error("notebook_migration_content_invalid");
  return value as LegacyContent[];
}

function parseChapters(account: NotebookStorage): Record<string, readonly unknown[]> {
  const current = account.getItem(KEYS.customChapters);
  if (current !== null) {
    const value: unknown = JSON.parse(current);
    if (!value || typeof value !== "object" || Array.isArray(value)
      || Object.values(value).some((chapters) => !Array.isArray(chapters))) throw new Error("notebook_migration_chapters_invalid");
    return value as Record<string, readonly unknown[]>;
  }
  const legacy = account.getItem(KEYS.legacyCustomChapters);
  const value: unknown = legacy === null ? [] : JSON.parse(legacy);
  if (!Array.isArray(value)) throw new Error("notebook_migration_chapters_invalid");
  return { math: value };
}

/** Synchronous: compute everything first, journal raw originals, commit marker last. */
export function migrateNotebookStorage(
  ownerId: string, storage: NotebookStorage = localStorage, now = new Date().toISOString(),
): { migrated: boolean; notebooks: Notebook[] } {
  recoverNotebookMigration(ownerId, storage);
  const account = createAccountStorageAdapter(ownerId, storage);
  let snapshot: Snapshot;
  let writes: [string, string][];
  let result: ReturnType<typeof buildNotebookMigration>;
  try {
    const notebooks = parseNotebooks(account.getItem(KEYS.notebooks));
    if (notebooks.length || account.getItem(KEYS.notebookMigration) === "1") return { migrated: false, notebooks };
    snapshot = Object.fromEntries(TRANSACTION_KEYS.map((key) => [key, account.getItem(key)])) as Snapshot;
    result = buildNotebookMigration({
      notebooks, entries: parseContent(snapshot[KEYS.entries]), flashcards: parseContent(snapshot[KEYS.flashcards]),
      customChaptersBySubject: parseChapters(account), now,
    });
    writes = [
      // Empty accounts do not acquire rewritten legacy collections.
      ...(result.entries.length ? [[KEYS.entries, JSON.stringify(result.entries)] as [string, string]] : []),
      ...(result.flashcards.length ? [[KEYS.flashcards, JSON.stringify(result.flashcards)] as [string, string]] : []),
      [KEYS.notebooks, JSON.stringify(result.notebooks)], [KEYS.notebookMigration, "1"],
    ];
  } catch (error) {
    throw new NotebookMigrationError("invalid_data", error);
  }
  try {
    account.setItem(KEYS.notebookMigrationPending, JSON.stringify(snapshot));
    for (const [key, value] of writes) account.setItem(key, value);
  } catch (error) {
    try {
      restoreSnapshot(account, snapshot);
      account.removeItem(KEYS.notebookMigrationPending);
    } catch (recoveryError) {
      // Retain the journal and refuse to expose a partial migration. Next load retries recovery.
      throw new NotebookMigrationError("recovery_failed", recoveryError);
    }
    throw new NotebookMigrationError("save_failed", error);
  }
  // The marker is the commit point. A failed journal cleanup must not undo a committed migration.
  try { account.removeItem(KEYS.notebookMigrationPending); } catch { /* next load cleans up */ }
  return { migrated: result.migrated, notebooks: result.notebooks };
}
