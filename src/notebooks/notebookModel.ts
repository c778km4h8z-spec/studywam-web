export const NOTEBOOK_COVERS = [
  "ruled", "grid", "dot", "graph", "plain", "kraft", "weave", "manuscript",
] as const;

export const MIGRATED_NOTEBOOK_TIMESTAMP = "2000-01-01T00:00:00.000Z";

export type NotebookCover = typeof NOTEBOOK_COVERS[number];
export type NotebookSection = { id: string; name: string; sortOrder: number };
export type Notebook = {
  id: string;
  name: string;
  // New books use NotebookCover. Preserve future cover values read from storage.
  cover: NotebookCover | (string & {});
  sections: NotebookSection[];
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
};
export type NotebookPlacement = { notebookId?: string; sectionId?: string | null };

export function normalizeMigratedNotebookTimestamp(book: Notebook): Notebook {
  if (!book.id.startsWith("nb-migrated-")
    || book.updatedAt !== book.createdAt
    || book.updatedAt === MIGRATED_NOTEBOOK_TIMESTAMP) return book;
  return {
    ...book,
    createdAt: MIGRATED_NOTEBOOK_TIMESTAMP,
    updatedAt: MIGRATED_NOTEBOOK_TIMESTAMP,
  };
}

export function validateNotebookName(value: string):
  { ok: true; name: string } | { ok: false; code: "empty" | "too_long" } {
  const name = value.trim();
  if (!name) return { ok: false, code: "empty" };
  if (Array.from(name).length > 30) return { ok: false, code: "too_long" };
  return { ok: true, name };
}

function notebookName(value: string): string {
  const result = validateNotebookName(value);
  if (!result.ok) throw new Error(`notebook_name_${result.code}`);
  return result.name;
}

export function hasDuplicateNotebookName(notebooks: readonly Notebook[], name: string): boolean {
  return notebooks.some((book) => book.name === name.trim());
}

export function displayNotebookCover(value: string): NotebookCover {
  return NOTEBOOK_COVERS.find((cover) => cover === value) ?? "plain";
}

export function leastUsedNotebookCover(notebooks: readonly Notebook[]): NotebookCover {
  const counts = NOTEBOOK_COVERS.map((cover) => notebooks.filter((book) => book.cover === cover).length);
  return NOTEBOOK_COVERS[counts.indexOf(Math.min(...counts))];
}

export function createNotebook(
  name: string,
  notebooks: readonly Notebook[],
  { cover = leastUsedNotebookCover(notebooks), now = new Date().toISOString(), uuid = crypto.randomUUID() }:
    { cover?: NotebookCover; now?: string; uuid?: string } = {},
): Notebook {
  return {
    id: `nb-${uuid}`, name: notebookName(name), cover, sections: [],
    sortOrder: Math.max(-1, ...notebooks.map((book) => book.sortOrder)) + 1,
    createdAt: now, updatedAt: now,
  };
}

export function renameNotebook(book: Notebook, name: string, now = new Date().toISOString()): Notebook {
  return { ...book, name: notebookName(name), updatedAt: now };
}

function sectionName(value: string): string {
  const name = value.trim();
  if (!name) throw new Error("notebook_section_name_empty");
  return name;
}

export function addNotebookSection(
  book: Notebook, name: string,
  { now = new Date().toISOString(), uuid = crypto.randomUUID() }: { now?: string; uuid?: string } = {},
): Notebook {
  return {
    ...book,
    sections: [...book.sections, {
      id: `ns-${uuid}`, name: sectionName(name),
      sortOrder: Math.max(-1, ...book.sections.map((section) => section.sortOrder)) + 1,
    }],
    updatedAt: now,
  };
}

export function renameNotebookSection(
  book: Notebook, sectionId: string, name: string, now = new Date().toISOString(),
): Notebook {
  const normalized = sectionName(name);
  if (!book.sections.some((section) => section.id === sectionId)) return book;
  return {
    ...book, updatedAt: now,
    sections: book.sections.map((section) => section.id === sectionId ? { ...section, name: normalized } : section),
  };
}

export function reorderNotebookSections(book: Notebook, ids: readonly string[], now = new Date().toISOString()): Notebook {
  const sections = new Map(book.sections.map((section) => [section.id, section]));
  if (ids.length !== sections.size || new Set(ids).size !== ids.length || ids.some((id) => !sections.has(id))) {
    throw new Error("notebook_section_order_invalid");
  }
  return { ...book, updatedAt: now, sections: ids.map((id, sortOrder) => ({ ...sections.get(id)!, sortOrder })) };
}

export function removeNotebookSection(book: Notebook, sectionId: string, now = new Date().toISOString()): Notebook {
  if (!book.sections.some((section) => section.id === sectionId)) return book;
  return { ...book, updatedAt: now, sections: book.sections.filter((section) => section.id !== sectionId) };
}

/** Missing books are 待整理; missing/deleted sections are simply unsectioned. */
export function resolveNotebookPlacement(content: NotebookPlacement, notebooks: readonly Notebook[]) {
  const notebook = notebooks.find((book) => book.id === content.notebookId) ?? null;
  const section = notebook?.sections.find((item) => item.id === content.sectionId) ?? null;
  return { notebook, section };
}

export function migratedNotebookId(subjectKey: string): string {
  return `nb-migrated-${subjectKey}`;
}

/** Stable FNV-1a 64-bit hash of UTF-8 bytes, independent of locale/input order. */
export function migratedSectionId(notebookId: string, name: string): string {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(`${notebookId}\0${name.trim()}`)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  }
  return `${notebookId}-section-${hash.toString(16).padStart(16, "0")}`;
}
