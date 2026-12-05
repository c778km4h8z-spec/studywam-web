import { UNCLASSIFIED_TOPIC, UNFILLED_REASON } from "./subjects.ts";
const LEGACY_INTERVALS = [2, 4, 7, 14, 30];

/**
 * Normalize one wrong-book record without changing the persisted format.
 * Older records only carried intervalIndex and no subject/classification fields.
 */
export function migrateEntry(entry: any) {
  let migrated = entry;
  if (migrated.easiness === undefined) {
    const index = migrated.intervalIndex ?? 0;
    migrated = {
      ...migrated,
      easiness: 2.5,
      repetition: index,
      interval: LEGACY_INTERVALS[index] ?? 30,
    };
  }
  if (migrated.chapter === undefined) migrated = { ...migrated, chapter: UNCLASSIFIED_TOPIC };
  if (migrated.chapterDetail === undefined) migrated = { ...migrated, chapterDetail: "" };
  if (migrated.category === undefined) migrated = { ...migrated, category: UNFILLED_REASON };
  if (migrated.categoryDetail === undefined) migrated = { ...migrated, categoryDetail: "" };
  if (migrated.subject === undefined) migrated = { ...migrated, subject: "math" };
  if (
    migrated.source !== "batch_check"
    && migrated.source !== "generated_practice"
    && migrated.source !== "manual"
  ) {
    migrated = { ...migrated, source: "manual" };
  }
  return migrated;
}

export function entryImageIds(entry: any): string[] {
  if (entry?.imageIds?.length) return entry.imageIds;
  return entry?.imageId ? [entry.imageId] : [];
}
