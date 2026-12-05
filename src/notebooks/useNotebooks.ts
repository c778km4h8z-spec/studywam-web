import { useCallback } from "react";
import {
  addNotebookSection,
  createNotebook,
  removeNotebookSection,
  renameNotebook,
  renameNotebookSection,
  reorderNotebookSections,
  type Notebook,
  type NotebookCover,
} from "./notebookModel.ts";

export type NotebookContent = {
  id: string;
  notebookId?: string;
  sectionId?: string | null;
  subject?: string;
  updatedAt?: string;
  [key: string]: unknown;
};

type PersistOptions<T> = { deletedEntries?: T[]; deletedCards?: T[] };

export function moveNotebookContent<T extends NotebookContent>(
  items: readonly T[],
  ids: readonly string[],
  notebookId: string,
  sectionId: string | null = null,
  now = new Date().toISOString(),
): T[] {
  const selected = new Set(ids);
  return items.map((item) => selected.has(item.id)
    ? { ...item, notebookId, sectionId, updatedAt: now }
    : item);
}

export function clearNotebookSection<T extends NotebookContent>(
  items: readonly T[],
  notebookId: string,
  sectionId: string,
  now = new Date().toISOString(),
): T[] {
  return items.map((item) => item.notebookId === notebookId && item.sectionId === sectionId
    ? { ...item, sectionId: null, updatedAt: now }
    : item);
}

export function commonPracticeSubject(items: readonly NotebookContent[]): string | null {
  if (!items.length) return null;
  const subjects = new Set(items.map((item) => String(item.subject || "math")));
  return subjects.size === 1 ? [...subjects][0] : null;
}

export function notebookContentCounts(
  notebookId: string,
  entries: readonly NotebookContent[],
  cards: readonly NotebookContent[],
) {
  return {
    wrong: entries.filter((item) => item.notebookId === notebookId).length,
    cards: cards.filter((item) => item.notebookId === notebookId).length,
  };
}

export function notebookDeletionPlan(
  notebookId: string,
  entries: readonly NotebookContent[],
  cards: readonly NotebookContent[],
): { kind: "empty" } | { kind: "content"; entryIds: string[]; cardIds: string[] } {
  const entryIds = entries.filter((item) => item.notebookId === notebookId).map((item) => item.id);
  const cardIds = cards.filter((item) => item.notebookId === notebookId).map((item) => item.id);
  return entryIds.length || cardIds.length ? { kind: "content", entryIds, cardIds } : { kind: "empty" };
}

export function reorderNotebooks(
  notebooks: readonly Notebook[],
  notebookId: string,
  direction: -1 | 1,
  now = new Date().toISOString(),
): Notebook[] {
  const ordered = [...notebooks].sort((a, b) => a.sortOrder - b.sortOrder);
  const index = ordered.findIndex((book) => book.id === notebookId);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= ordered.length) return [...notebooks];
  [ordered[index], ordered[target]] = [ordered[target], ordered[index]];
  return ordered.map((book, sortOrder) => ({
    ...book,
    sortOrder,
    ...(book.id === notebookId || book.id === ordered[index].id ? { updatedAt: now } : {}),
  }));
}

export type UseNotebooksOptions<TEntry extends NotebookContent, TCard extends NotebookContent> = {
  notebooks: Notebook[];
  entries: TEntry[];
  cards: TCard[];
  persistNotebooks: (next: Notebook[], options?: { deletedNotebooks?: Notebook[] }) => boolean;
  persistEntries: (next: TEntry[], options?: PersistOptions<TEntry>) => boolean;
  persistCards: (next: TCard[], options?: PersistOptions<TCard>) => boolean;
  deleteEntries: (ids: string[]) => Promise<boolean> | boolean;
  deleteCards: (ids: string[]) => Promise<boolean> | boolean;
};

export default function useNotebooks<TEntry extends NotebookContent, TCard extends NotebookContent>({
  notebooks,
  entries,
  cards,
  persistNotebooks,
  persistEntries,
  persistCards,
  deleteEntries,
  deleteCards,
}: UseNotebooksOptions<TEntry, TCard>) {
  const updateBook = useCallback((nextBook: Notebook) => persistNotebooks(
    notebooks.map((book) => book.id === nextBook.id ? nextBook : book),
  ), [notebooks, persistNotebooks]);

  const create = useCallback((name: string, cover?: NotebookCover) => {
    const book = createNotebook(name, notebooks, cover ? { cover } : undefined);
    return persistNotebooks([...notebooks, book]) ? book : null;
  }, [notebooks, persistNotebooks]);

  const rename = useCallback((id: string, name: string) => {
    const book = notebooks.find((item) => item.id === id);
    return book ? updateBook(renameNotebook(book, name)) : false;
  }, [notebooks, updateBook]);

  const changeCover = useCallback((id: string, cover: NotebookCover) => {
    const book = notebooks.find((item) => item.id === id);
    return book ? updateBook({ ...book, cover, updatedAt: new Date().toISOString() }) : false;
  }, [notebooks, updateBook]);

  const reorder = useCallback((id: string, direction: -1 | 1) => (
    persistNotebooks(reorderNotebooks(notebooks, id, direction))
  ), [notebooks, persistNotebooks]);

  const addSection = useCallback((id: string, name: string) => {
    const book = notebooks.find((item) => item.id === id);
    if (!book) return null;
    const next = addNotebookSection(book, name);
    return updateBook(next) ? next.sections.at(-1) || null : null;
  }, [notebooks, updateBook]);

  const renameSection = useCallback((id: string, sectionId: string, name: string) => {
    const book = notebooks.find((item) => item.id === id);
    return book ? updateBook(renameNotebookSection(book, sectionId, name)) : false;
  }, [notebooks, updateBook]);

  const reorderSections = useCallback((id: string, sectionIds: readonly string[]) => {
    const book = notebooks.find((item) => item.id === id);
    return book ? updateBook(reorderNotebookSections(book, sectionIds)) : false;
  }, [notebooks, updateBook]);

  const removeSection = useCallback((id: string, sectionId: string) => {
    const book = notebooks.find((item) => item.id === id);
    if (!book) return false;
    const now = new Date().toISOString();
    const nextEntries = clearNotebookSection(entries, id, sectionId, now);
    const nextCards = clearNotebookSection(cards, id, sectionId, now);
    if (!persistEntries(nextEntries) || !persistCards(nextCards)) return false;
    return updateBook(removeNotebookSection(book, sectionId, now));
  }, [cards, entries, notebooks, persistCards, persistEntries, updateBook]);

  const move = useCallback(({
    entryIds = [], cardIds = [], notebookId, sectionId = null,
  }: { entryIds?: string[]; cardIds?: string[]; notebookId: string; sectionId?: string | null }) => {
    const now = new Date().toISOString();
    return persistEntries(moveNotebookContent(entries, entryIds, notebookId, sectionId, now))
      && persistCards(moveNotebookContent(cards, cardIds, notebookId, sectionId, now));
  }, [cards, entries, persistCards, persistEntries]);

  const deleteEmpty = useCallback((id: string) => {
    const book = notebooks.find((item) => item.id === id);
    if (!book) return false;
    const counts = notebookContentCounts(id, entries, cards);
    if (counts.wrong || counts.cards) return false;
    return persistNotebooks(notebooks.filter((item) => item.id !== id), { deletedNotebooks: [book] });
  }, [cards, entries, notebooks, persistNotebooks]);

  const deleteAndMove = useCallback((id: string, destinationId: string) => {
    const book = notebooks.find((item) => item.id === id);
    if (!book || id === destinationId || !notebooks.some((item) => item.id === destinationId)) return false;
    const entryIds = entries.filter((item) => item.notebookId === id).map((item) => item.id);
    const cardIds = cards.filter((item) => item.notebookId === id).map((item) => item.id);
    if (!move({ entryIds, cardIds, notebookId: destinationId })) return false;
    return persistNotebooks(notebooks.filter((item) => item.id !== id), { deletedNotebooks: [book] });
  }, [cards, entries, move, notebooks, persistNotebooks]);

  const deleteWithContents = useCallback(async (id: string) => {
    const book = notebooks.find((item) => item.id === id);
    if (!book) return false;
    const entryIds = entries.filter((item) => item.notebookId === id).map((item) => item.id);
    const cardIds = cards.filter((item) => item.notebookId === id).map((item) => item.id);
    if (!await deleteEntries(entryIds) || !await deleteCards(cardIds)) return false;
    return persistNotebooks(notebooks.filter((item) => item.id !== id), { deletedNotebooks: [book] });
  }, [cards, deleteCards, deleteEntries, entries, notebooks, persistNotebooks]);

  return {
    create, rename, changeCover, reorder,
    addSection, renameSection, reorderSections, removeSection,
    move, deleteEmpty, deleteAndMove, deleteWithContents,
  };
}
