import { ACCOUNT_LOCAL_STORAGE_KEYS as KEYS, createAccountStorageAdapter } from "../src/account/localAccountStorage.ts";

export const NOW = "2026-09-17T08:00:00.000Z";

export function notebookMemoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

export function seedNotebookMigration(ownerId = "user-a") {
  const storage = notebookMemoryStorage();
  const account = createAccountStorageAdapter(ownerId, storage);
  account.setItem(KEYS.entries, JSON.stringify([
    { id: "entry-1", subject: "physics", chapter: "其他", chapterDetail: "力学", category: "计算错了",
      imageIds: ["image-1"], stuckPoint: { text: "受力方向" }, repetition: 4, interval: 60, easiness: 2.7,
      nextReview: "2026-10-01", updatedAt: "2026-09-01T01:00:00.000Z" },
  ], null, 2));
  account.setItem(KEYS.flashcards, JSON.stringify([{ id: "card-1", subject: "物理", chapter: "力学", front: "F", back: "B" }]));
  account.setItem(KEYS.customChapters, JSON.stringify({ physics: ["实验", "力学"] }));
  return { storage, account };
}
