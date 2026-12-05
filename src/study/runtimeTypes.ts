import type { StoredHistorySession } from "../history/runtimeTypes.ts";

// 错题记录来自本地存储或网络，字段很自由；只按名标出本页真正读取的部分，其余
// 走索引签名。形状和 wrongBook/WrongBookPage.tsx 里的同名接口保持一致，App 组装
// 的对象才能直接作为依赖注入传给那两个页面。
export interface WrongBookEntry {
  id: string;
  problem?: string;
  chapter?: string;
  chapterDetail?: string;
  category?: string;
  categoryDetail?: string;
  title?: string;
  subject?: string;
  source?: string;
  status?: string;
  reviewCount?: number;
  repetition?: number;
  interval?: number;
  easiness?: number;
  imageId?: string | null;
  imageIds?: string[];
  cloudImageMissing?: boolean;
  dateAdded?: unknown;
  nextReview?: unknown;
  updatedAt?: string;
  historySessionId?: string;
  generatedQuestionId?: string;
  diagramForbid?: string[];
  stuckPoint?: unknown;
  [key: string]: unknown;
}

// 学习卡片和错题共用同一套 SM-2 引擎；卡片有正反面、没有错题原因那一组字段。
export interface StudyCard {
  id: string;
  subject?: string;
  chapter?: string;
  front?: string;
  back?: string;
  status?: string;
  reviewCount?: number;
  repetition?: number;
  interval?: number;
  easiness?: number;
  nextReview?: unknown;
  dateAdded?: unknown;
  updatedAt?: string;
  [key: string]: unknown;
}

// 报告统计和 SM-2 更新按名读取日期与进度字段；这些字段在运行时一定是
// string / number，但存储层的类型是 unknown，所以在计算入口收一次，
// 只做类型收窄，不改变传进来的对象。
export type GradedEntry = WrongBookEntry & {
  nextReview: string;
  dateAdded: string;
  easiness: number;
  repetition: number;
  interval: number;
  reviewCount: number;
};

export type GradedCard = StudyCard & {
  nextReview: string;
  dateAdded: string;
  easiness: number;
  repetition: number;
  interval: number;
  reviewCount: number;
};

// useStudyData 的上下文是 any（Provider 那一侧没有收窄出口），这里按 App 实际
// 使用的字段声明一遍，让集合上的 map/filter 回调能拿到元素类型。
export interface StudyDataRuntime {
  ready: boolean;
  notebooks: import("../notebooks/notebookModel").Notebook[];
  lastNotebookId: string | null;
  entries: WrongBookEntry[];
  setEntries: (next: WrongBookEntry[] | ((current: WrongBookEntry[]) => WrongBookEntry[])) => void;
  flashcards: StudyCard[];
  setFlashcards: (next: StudyCard[] | ((current: StudyCard[]) => StudyCard[])) => void;
  customChaptersBySubject: Record<string, string[]>;
  setCustomChaptersBySubject: (
    next: Record<string, string[]> | ((current: Record<string, string[]>) => Record<string, string[]>),
  ) => void;
  problemText: string;
  setProblemText: (next: string | ((current: string) => string)) => void;
  chatInput: string;
  setChatInput: (next: string | ((current: string) => string)) => void;
  historyOwnerId: string;
  historySessions: StoredHistorySession[];
  setHistorySessions: (next: StoredHistorySession[] | ((current: StoredHistorySession[]) => StoredHistorySession[])) => void;
  historyReady: boolean;
  setHistoryReady: (next: boolean | ((current: boolean) => boolean)) => void;
  historyPruneTotal: number;
  setHistoryPruneTotal: (next: number | ((current: number) => number)) => void;
  historyPruneAcknowledged: boolean;
  setHistoryPruneAcknowledged: (next: boolean | ((current: boolean) => boolean)) => void;
  historyPruneNoticeKey: (ownerId: unknown) => string;
  localStorageStats: { imageBytes?: number; [key: string]: unknown };
  localStorageError: string;
  setLocalStorageError: (next: string | ((current: string) => string)) => void;
  refreshLocalStudyData: () => Promise<StoredHistorySession[]>;
  scheduleHistoryDeletionTombstones: (sessions: unknown) => void;
  persistEntries: (entries: WrongBookEntry[] | ((current: WrongBookEntry[]) => WrongBookEntry[]), options?: { deletedEntries?: WrongBookEntry[] }) => boolean;
  persistFlashcards: (cards: StudyCard[] | ((current: StudyCard[]) => StudyCard[]), options?: { deletedCards?: StudyCard[] }) => boolean;
  persistCustomChapters: (chapters: Record<string, string[]>) => unknown;
  persistNotebooks: (notebooks: import("../notebooks/notebookModel").Notebook[], options?: { deletedNotebooks?: import("../notebooks/notebookModel").Notebook[] }) => boolean;
  persistLastNotebook: (notebookId: string | null) => boolean;
  replaceStudyCollections: (collections: {
    nextEntries: WrongBookEntry[];
    nextFlashcards: StudyCard[];
    nextChapters: Record<string, string[]>;
    nextNotebooks?: import("../notebooks/notebookModel").Notebook[];
  }) => boolean;
  isCurrentOwner: () => boolean;
}


