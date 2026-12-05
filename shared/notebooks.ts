/** The only notebook fields allowed across the cloud/backup boundary. */
import { preserveNotebookStudyPlacement } from "./notebookStudy.ts";
export type NotebookSection = { id: string; name: string; sortOrder: number };
export type NotebookRecord = {
  id: string; name: string; cover: string; sections: NotebookSection[];
  sortOrder: number; createdAt: string; updatedAt: string;
};

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
const text = (value: unknown): value is string => typeof value === "string" && Boolean(value.trim()) && !/data:image\//i.test(value);
const date = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
const order = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

export function notebookPayload(value: unknown): NotebookRecord | null {
  if (!object(value) || !text(value.id) || !text(value.name) || Array.from(value.name.trim()).length > 30
    || !text(value.cover) || !order(value.sortOrder) || !date(value.createdAt) || !date(value.updatedAt)
    || !Array.isArray(value.sections)) return null;
  const sections: NotebookSection[] = [];
  const ids = new Set<string>();
  for (const section of value.sections) {
    if (!object(section) || !text(section.id) || !text(section.name) || !order(section.sortOrder) || ids.has(section.id)) return null;
    ids.add(section.id);
    sections.push({ id: section.id, name: section.name, sortOrder: section.sortOrder });
  }
  return { id: value.id, name: value.name, cover: value.cover, sections, sortOrder: value.sortOrder,
    createdAt: value.createdAt, updatedAt: value.updatedAt };
}

export function isUntouchedMigratedNotebook(book: NotebookRecord): boolean {
  return book.id.startsWith("nb-migrated-") && Date.parse(book.updatedAt) === Date.parse(book.createdAt);
}

/** Untouched migrations form a union; user-edited books use whole-record LWW. */
export function mergeNotebookVersions(current: NotebookRecord, incoming: NotebookRecord): NotebookRecord {
  if (current.id !== incoming.id) throw new Error("notebook_identity_mismatch");
  if (!isUntouchedMigratedNotebook(current) || !isUntouchedMigratedNotebook(incoming)) {
    return Date.parse(incoming.updatedAt) > Date.parse(current.updatedAt) ? incoming : current;
  }
  const earlier = Date.parse(incoming.createdAt) < Date.parse(current.createdAt) ? incoming : current;
  const sections = new Map<string, NotebookSection>();
  // A deterministic tie breaker also makes equal timestamps commutative.
  for (const section of [...current.sections, ...incoming.sections]) {
    const previous = sections.get(section.id);
    if (!previous || section.name < previous.name) sections.set(section.id, section);
  }
  const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
  const base = Date.parse(current.createdAt) === Date.parse(incoming.createdAt)
    ? (JSON.stringify(current) < JSON.stringify(incoming) ? current : incoming) : earlier;
  return { ...base, createdAt: earlier.createdAt, updatedAt: earlier.createdAt,
    sections: [...sections.values()].sort((a, b) => compare(a.name, b.name) || compare(a.id, b.id))
      .map((section, sortOrder) => ({ ...section, sortOrder })) };
}

/** Absence means unknown; null is an explicit user choice and must survive. */
export function preserveNotebookPlacement(
  current: Record<string, unknown> | null | undefined, incoming: Record<string, unknown>,
): Record<string, unknown> {
  if (!current || Object.hasOwn(incoming, "notebookId")) return incoming;
  const result = { ...incoming };
  for (const key of ["notebookId", "sectionId"] as const) {
    if (Object.hasOwn(current, key)) result[key] = current[key];
  }
  return result;
}

type PushRecord = {
  recordType: string; localId: string; payload: Record<string, unknown>;
  updatedAt: string | null; createdAt: string | null; deletedAt: string | null;
};
type StoredRecord = { payload?: unknown; updated_at?: string; created_at?: string; deleted_at?: string | null };

/** Shared by the two server adapters. Never revive a newer tombstone. */
export function mergeNotebookAwarePush<T extends PushRecord>(incoming: T, current?: StoredRecord): T | null {
  if (!current) return incoming;
  if (incoming.recordType === "notebook" && !incoming.deletedAt && !current.deleted_at) {
    const local = notebookPayload(current.payload);
    const remote = notebookPayload(incoming.payload);
    if (local && remote) {
      const merged = mergeNotebookVersions(local, remote);
      if (JSON.stringify(merged) === JSON.stringify(local)) return null;
      return { ...incoming, payload: merged, updatedAt: merged.updatedAt, createdAt: merged.createdAt };
    }
  }
  if (Date.parse(incoming.updatedAt || "") <= Date.parse(current.updated_at || "")) return null;
  if (!incoming.deletedAt && !current.deleted_at && incoming.recordType === "history") {
    return { ...incoming, payload: preserveNotebookStudyPlacement(object(current.payload) ? current.payload : null, incoming.payload) };
  }
  if (!incoming.deletedAt && !current.deleted_at && ["mistake", "flashcard"].includes(incoming.recordType)) {
    return { ...incoming, payload: preserveNotebookPlacement(object(current.payload) ? current.payload : null, incoming.payload) };
  }
  return incoming;
}
