import {
  ACCOUNT_LOCAL_STORAGE_KEYS as KEYS,
  createAccountStorageAdapter,
} from "../account/localAccountStorage.ts";
import { normalizeMigratedNotebookTimestamp } from "./notebookModel.ts";
import type { Notebook } from "./notebookModel.ts";

export type NotebookStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function parseNotebooks(raw: string | null): Notebook[] {
  if (raw === null) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || parsed.some((book: unknown) => !isObject(book)
    || typeof book.id !== "string" || !book.id
    || typeof book.name !== "string" || typeof book.cover !== "string"
    || typeof book.sortOrder !== "number" || !Number.isFinite(book.sortOrder)
    || typeof book.createdAt !== "string" || typeof book.updatedAt !== "string"
    || !Array.isArray(book.sections) || book.sections.some((section: unknown) => !isObject(section)
      || typeof section.id !== "string" || !section.id || typeof section.name !== "string"
      || typeof section.sortOrder !== "number" || !Number.isFinite(section.sortOrder)))) {
    throw new Error("notebook_storage_invalid");
  }
  // Keep the original objects, including future fields and unknown cover values.
  return (parsed as Notebook[]).map(normalizeMigratedNotebookTimestamp);
}

export function readNotebooks(ownerId: string, storage: NotebookStorage = localStorage): Notebook[] {
  return parseNotebooks(createAccountStorageAdapter(ownerId, storage).getItem(KEYS.notebooks));
}

export function writeNotebooks(ownerId: string, notebooks: readonly Notebook[], storage: NotebookStorage = localStorage): void {
  const serialized = JSON.stringify(notebooks);
  parseNotebooks(serialized);
  createAccountStorageAdapter(ownerId, storage).setItem(KEYS.notebooks, serialized);
}

export function readLastNotebook(ownerId: string, storage: NotebookStorage = localStorage): string | null {
  return createAccountStorageAdapter(ownerId, storage).getItem(KEYS.lastNotebook);
}

export function writeLastNotebook(ownerId: string, notebookId: string | null, storage: NotebookStorage = localStorage): void {
  const account = createAccountStorageAdapter(ownerId, storage);
  if (notebookId === null) account.removeItem(KEYS.lastNotebook);
  else account.setItem(KEYS.lastNotebook, notebookId);
}
