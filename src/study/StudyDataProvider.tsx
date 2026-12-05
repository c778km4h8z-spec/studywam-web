import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useAuth } from "../auth/AuthContext.tsx";
import {
  ACCOUNT_LOCAL_STORAGE_KEYS,
  createAccountStorageAdapter,
  migrateLegacyAccountStorage,
  readAccountStorageValue,
  writeAccountStorageValue,
} from "../account/localAccountStorage.ts";
import { readDraft, writeDraft, DRAFT_KEYS } from "../account/runtimeStorage.ts";
import { useCloudSyncRuntime } from "../cloud/useCloudSyncController.tsx";
import {
  getLocalStudyStorageStats,
  LOCAL_HISTORY_LIMIT,
  migrateLegacyStudyStorage,
  requestPersistentLocalStorage,
  applyLegacyHistorySummary,
} from "../localStudyStorage.ts";
import {
  LocalStudyMigrationError,
  migrateLocalStudyData,
} from "../localStudyMigration.ts";
import {
  buildLocalCloudRecords,
  createCloudTombstone,
  mergeCloudStudyRecords,
} from "../cloudStudySync.ts";
import { useHistoryStore, historyPruneNoticeKey, readHistoryPruneAcknowledged } from "../history/useHistoryStore.ts";
import { migrateEntry } from "./studyData.ts";
import type { Notebook } from "../notebooks/notebookModel.ts";
import { migrateNotebookStorage, NotebookMigrationError } from "../notebooks/notebookMigration.ts";
import { readLastNotebook, writeLastNotebook, writeNotebooks } from "../notebooks/notebookStore.ts";
import { notebooksCopy } from "../copy/notebooks.ts";
import { persistStudyBackupLocalData } from "../studyBackup.ts";
import { conversationCopy as cc } from "../copy/conversation.ts";

const DEFAULT_SUBJECT = "math";
const LOCAL_STORAGE_ERROR = cc.studyDataUnreadable;
const StudyDataContext = createContext<any>(null);
const buildCloudRecords = buildLocalCloudRecords as any;
const mergeCloudRecords = mergeCloudStudyRecords as any;
const createTombstone = createCloudTombstone as any;

function staleRuntimeError() {
  const error: any = new Error("stale account runtime");
  error.code = "stale_account_runtime";
  return error;
}

function assertCurrentRuntime(isCurrent: () => boolean, signal?: AbortSignal) {
  if (signal?.aborted || !isCurrent()) throw staleRuntimeError();
}

export function StudyDataProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth() as any;
  const cloud = useCloudSyncRuntime();
  const ownerId = String(user?.id || "").trim();
  const historyOwnerId = ownerId || "local-user";
  const [ready, setReady] = useState(false);
  const [entries, setEntries] = useState<any[]>([]);
  const [flashcards, setFlashcards] = useState<any[]>([]);
  const [customChaptersBySubject, setCustomChaptersBySubject] = useState<Record<string, any[]>>({});
  const [notebooks, setNotebooks] = useState<Notebook[]>([]);
  const [lastNotebookId, setLastNotebookId] = useState<string | null>(null);
  const [problemText, setProblemText] = useState(() => readDraft(ownerId, DRAFT_KEYS.problemText));
  const [chatInput, setChatInput] = useState(() => readDraft(ownerId, DRAFT_KEYS.chatInput));
  const [historyPruneAcknowledged, setHistoryPruneAcknowledged] = useState(() =>
    readHistoryPruneAcknowledged(ownerId)
  );
  const [loadError, setLoadError] = useState("");
  const [manualError, setManualError] = useState("");

  const runtimeRef = useRef<any>({ ownerId, version: 0 });
  const entriesRef = useRef<any[]>(entries);
  const flashcardsRef = useRef<any[]>(flashcards);
  const customChaptersRef = useRef<Record<string, any[]>>(customChaptersBySubject);
  const notebooksReadyRef = useRef(false);
  const notebooksRef = useRef<Notebook[]>(notebooks);
  const storageReadableRef = useRef(true);
  const historySessionsRef = useRef<any[]>([]);
  entriesRef.current = entries;
  flashcardsRef.current = flashcards;
  customChaptersRef.current = customChaptersBySubject;
  notebooksRef.current = notebooks;

  const scheduleHistoryDeletionTombstones = useCallback((sessions: any[] = []) => {
    if (runtimeRef.current.ownerId !== ownerId || !ownerId || !Array.isArray(sessions) || sessions.length === 0) return;
    const deletedAt = new Date().toISOString();
    const tombstones = sessions
      .map((session: any) => createTombstone({
        recordType: "history",
        localId: session.id,
        subject: session.subject || DEFAULT_SUBJECT,
        updatedAt: deletedAt,
      }))
      .filter(Boolean);
    if (tombstones.length) cloud.schedule(tombstones);
  }, [cloud.schedule, ownerId]);

  const historyStore = useHistoryStore({
    ownerId: historyOwnerId,
    pruneAcknowledged: historyPruneAcknowledged,
    onPruned: scheduleHistoryDeletionTombstones,
  });
  historySessionsRef.current = historyStore.historySessions;

  useEffect(() => {
    const run = { ownerId, version: runtimeRef.current.version + 1 };
    runtimeRef.current = run;
    setReady(false);
    setEntries([]);
    setFlashcards([]);
    setCustomChaptersBySubject({});
    setNotebooks([]);
    setLastNotebookId(null);
    notebooksReadyRef.current = false;
    storageReadableRef.current = true;
    setProblemText("");
    setChatInput("");
    setHistoryPruneAcknowledged(readHistoryPruneAcknowledged(ownerId));
    setLoadError("");
    setManualError("");

    const isCurrent = () => runtimeRef.current === run;
    if (!ownerId) {
      setReady(true);
      return () => {
        if (isCurrent()) runtimeRef.current = { ownerId: "", version: run.version + 1 };
      };
    }

    void (async () => {
      let migrationError: any = null;
      try {
        // Snapshot/migration runs before account data is read. Its existing
        // format and legacy claim rules are intentionally left untouched.
        await migrateLocalStudyData({ snapshotOwnerId: ownerId });
        const legacyAccount = migrateLegacyAccountStorage(ownerId);
        await migrateLegacyStudyStorage(ownerId, { claimLegacy: legacyAccount.ownsLegacy });
      } catch (error: any) {
        migrationError = error;
      }
      if (!isCurrent()) return;

      // Run against raw stored records before the legacy display normalizer;
      // notebook migration may add placement fields, never rewrite old fields.
      if (!migrationError) {
        try {
          const migrated = migrateNotebookStorage(ownerId);
          const lastNotebook = readLastNotebook(ownerId);
          setNotebooks(migrated.notebooks);
          notebooksRef.current = migrated.notebooks;
          setLastNotebookId(lastNotebook);
          notebooksReadyRef.current = true;
        } catch (error) {
          migrationError = error instanceof NotebookMigrationError
            ? error : new NotebookMigrationError("invalid_data", error);
          if (migrationError.code === "recovery_failed") {
            storageReadableRef.current = false;
            setLoadError(notebooksCopy.migrationError);
            setReady(true);
            return;
          }
        }
      }

      let nextEntries: any[] = [];
      try {
        const raw = readAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.entries);
        const parsed = raw ? JSON.parse(raw) : [];
        nextEntries = Array.isArray(parsed) ? parsed.map(migrateEntry) : [];
      } catch {
        nextEntries = [];
      }

      let nextChapters: Record<string, any[]> = {};
      try {
        const rawV2 = readAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.customChapters);
        if (rawV2) {
          nextChapters = JSON.parse(rawV2);
        } else {
          const rawOld = readAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.legacyCustomChapters);
          const oldList = rawOld ? JSON.parse(rawOld) : [];
          nextChapters = oldList.length ? { [DEFAULT_SUBJECT]: oldList } : {};
        }
      } catch {
        nextChapters = {};
      }

      let nextFlashcards: any[] = [];
      try {
        const rawCards = readAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.flashcards);
        const parsedCards = rawCards ? JSON.parse(rawCards) : [];
        nextFlashcards = Array.isArray(parsedCards) ? parsedCards : [];
      } catch {
        nextFlashcards = [];
      }

      if (!isCurrent()) return;
      entriesRef.current = nextEntries;
      flashcardsRef.current = nextFlashcards;
      customChaptersRef.current = nextChapters;
      setEntries(nextEntries);
      setCustomChaptersBySubject(nextChapters);
      setFlashcards(nextFlashcards);
      setProblemText(readDraft(ownerId, DRAFT_KEYS.problemText));
      setChatInput(readDraft(ownerId, DRAFT_KEYS.chatInput));
      if (migrationError) {
        setLoadError(
          migrationError instanceof LocalStudyMigrationError || migrationError instanceof NotebookMigrationError
            ? migrationError.message
            : cc.migrationIncomplete
        );
      }
      setReady(true);
    })();

    return () => {
      if (isCurrent()) runtimeRef.current = { ownerId: "", version: run.version + 1 };
    };
  }, [ownerId]);

  useEffect(() => {
    if (!ready || !ownerId) return undefined;
    void requestPersistentLocalStorage();
    return undefined;
  }, [ownerId, ready]);

  useEffect(() => {
    if (ready) writeDraft(ownerId, DRAFT_KEYS.problemText, problemText);
  }, [ownerId, problemText, ready]);

  useEffect(() => {
    if (ready) writeDraft(ownerId, DRAFT_KEYS.chatInput, chatInput);
  }, [chatInput, ownerId, ready]);

  const isCurrentOwner = useCallback(() => (
    Boolean(ownerId) && runtimeRef.current.ownerId === ownerId && storageReadableRef.current
  ), [ownerId]);

  // `next` may be computed from the latest list: a save that awaited first (images, the notebook picker, an earlier save in
  // the same batch) must not write back the list it saw before waiting, or it drops what was saved meanwhile.
  const persistEntries = useCallback((nextOrUpdate: any[] | ((current: any[]) => any[]), { deletedEntries = [] }: { deletedEntries?: any[] } = {}) => {
    if (!isCurrentOwner()) return false;
    const previous = entriesRef.current;
    const next = typeof nextOrUpdate === "function" ? nextOrUpdate(previous) : nextOrUpdate;
    entriesRef.current = next;
    setEntries(next);
    try {
      writeAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.entries, JSON.stringify(next));
    } catch {
      entriesRef.current = previous;
      setEntries(previous);
      return false;
    }
    if (deletedEntries.length) {
      const deletedAt = new Date().toISOString();
      const tombstones = deletedEntries.map((entry: any) => createTombstone({
        recordType: "mistake",
        localId: entry.id,
        subject: entry.subject || DEFAULT_SUBJECT,
        updatedAt: deletedAt,
      })).filter(Boolean);
      if (tombstones.length) cloud.schedule(tombstones);
    } else {
      cloud.schedule(buildCloudRecords({
        notebooks: notebooksRef.current,
        entries: next,
        flashcards: flashcardsRef.current,
        historySessions: historySessionsRef.current,
      }));
    }
    return true;
  }, [cloud.schedule, isCurrentOwner, ownerId]);

  const persistFlashcards = useCallback((nextOrUpdate: any[] | ((current: any[]) => any[]), { deletedCards = [] }: { deletedCards?: any[] } = {}) => {
    if (!isCurrentOwner()) return false;
    const previous = flashcardsRef.current;
    const next = typeof nextOrUpdate === "function" ? nextOrUpdate(previous) : nextOrUpdate;
    flashcardsRef.current = next;
    setFlashcards(next);
    try {
      writeAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.flashcards, JSON.stringify(next));
    } catch {
      flashcardsRef.current = previous;
      setFlashcards(previous);
      return false;
    }
    if (deletedCards.length) {
      const deletedAt = new Date().toISOString();
      const tombstones = deletedCards.map((card: any) => createTombstone({
        recordType: "flashcard",
        localId: card.id,
        subject: card.subject || null,
        updatedAt: deletedAt,
      })).filter(Boolean);
      if (tombstones.length) cloud.schedule(tombstones);
    } else {
      cloud.schedule(buildCloudRecords({
        notebooks: notebooksRef.current,
        entries: entriesRef.current,
        flashcards: next,
        historySessions: historySessionsRef.current,
      }));
    }
    return true;
  }, [cloud.schedule, isCurrentOwner, ownerId]);

  const persistCustomChapters = useCallback((next: Record<string, any[]>) => {
    if (!isCurrentOwner()) return false;
    const previous = customChaptersRef.current;
    customChaptersRef.current = next;
    setCustomChaptersBySubject(next);
    try {
      writeAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.customChapters, JSON.stringify(next));
      return true;
    } catch {
      customChaptersRef.current = previous;
      setCustomChaptersBySubject(previous);
      return false;
    }
  }, [isCurrentOwner, ownerId]);

  const persistNotebooks = useCallback((next: Notebook[], { deletedNotebooks = [] }: { deletedNotebooks?: Notebook[] } = {}) => {
    if (!isCurrentOwner() || !notebooksReadyRef.current) return false;
    try {
      writeNotebooks(ownerId, next);
      notebooksRef.current = next;
      setNotebooks(next);
    } catch {
      return false;
    }
    if (deletedNotebooks.length) {
      const updatedAt = new Date().toISOString();
      cloud.schedule(deletedNotebooks.map((book) => createTombstone({ recordType: "notebook", localId: book.id, updatedAt })).filter(Boolean));
    }
    cloud.schedule(buildCloudRecords({ notebooks: next, entries: entriesRef.current, flashcards: flashcardsRef.current,
      historySessions: historySessionsRef.current }));
    return true;
  }, [cloud.schedule, isCurrentOwner, ownerId]);

  const persistLastNotebook = useCallback((notebookId: string | null) => {
    if (!isCurrentOwner() || !notebooksReadyRef.current) return false;
    try {
      writeLastNotebook(ownerId, notebookId);
      setLastNotebookId(notebookId);
      return true;
    } catch {
      return false;
    }
  }, [isCurrentOwner, ownerId]);

  const replaceStudyCollections = useCallback(({
    nextEntries,
    nextFlashcards,
    nextChapters,
    nextNotebooks,
  }: {
    nextEntries: any[];
    nextFlashcards: any[];
    nextChapters: Record<string, any[]>;
    nextNotebooks?: Notebook[];
  }) => {
    if (!isCurrentOwner()) return false;
    entriesRef.current = nextEntries;
    flashcardsRef.current = nextFlashcards;
    customChaptersRef.current = nextChapters;
    setEntries(nextEntries);
    setFlashcards(nextFlashcards);
    setCustomChaptersBySubject(nextChapters);
    if (nextNotebooks) {
      notebooksRef.current = nextNotebooks;
      setNotebooks(nextNotebooks);
    }
    return true;
  }, [isCurrentOwner]);

  const markRestoredEntryIds = useCallback((restoredEntryIds: string[] = [], expectedOwnerId = ownerId) => {
    if (!isCurrentOwner() || expectedOwnerId !== ownerId) return;
    const restored = new Set(restoredEntryIds || []);
    const next = entriesRef.current.map((entry) => restored.has(entry.id)
      ? { ...entry, cloudImageMissing: false }
      : entry);
    entriesRef.current = next;
    try {
      writeAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.entries, JSON.stringify(next));
    } catch {
      return;
    }
    setEntries(next);
  }, [isCurrentOwner, ownerId]);

  const refreshLocalStudyData = historyStore.refresh;
  const readLocalRecords = useCallback(() => buildCloudRecords({
    notebooks: notebooksRef.current,
    entries: entriesRef.current,
    flashcards: flashcardsRef.current,
    historySessions: historySessionsRef.current,
  }), []);

  const applyCloudRemoteRecords = useCallback(async (
    records: any[],
    { signal }: { signal?: AbortSignal } = {},
  ) => {
    const runOwnerId = ownerId;
    const run = runtimeRef.current;
    const isCurrent = () => runtimeRef.current === run && runtimeRef.current.ownerId === runOwnerId;
    assertCurrentRuntime(isCurrent, signal);
    if (!storageReadableRef.current) throw new NotebookMigrationError("recovery_failed", null);
    const mergeWithCurrent = () => mergeCloudRecords({
      notebooks: notebooksRef.current,
      entries: entriesRef.current,
      flashcards: flashcardsRef.current,
      historySessions: historySessionsRef.current,
    }, records, { historyOwnerId: runOwnerId });
    const base = { notebooks: notebooksRef.current, entries: entriesRef.current, flashcards: flashcardsRef.current };
    let merged = mergeWithCurrent();
    const { changes } = merged;

    // A later local edit may retain a remotely deleted mistake while the
    // asynchronous history writes are pending. Keep its cached image bytes:
    // deleting here cannot be atomic with the localStorage record merge.
    // Explicit local deletion still removes images through its normal path.
    await Promise.all(changes.historyDeleted.map((session: any) => applyLegacyHistorySummary(runOwnerId, session, true)));
    assertCurrentRuntime(isCurrent, signal);
    await Promise.all(changes.historyUpserted.map((session: any) => applyLegacyHistorySummary(runOwnerId, session)));
    assertCurrentRuntime(isCurrent, signal);
    // A mistake, card or book edited while the steps above were waiting must not be overwritten by the pre-wait
    // snapshot: merge the same remote records into the lists as they are now (audit F2; same idea as the import path).
    if (notebooksRef.current !== base.notebooks || entriesRef.current !== base.entries || flashcardsRef.current !== base.flashcards) {
      merged = mergeWithCurrent();
    }
    const normalizedEntries = merged.entries.map(migrateEntry);
    try {
      persistStudyBackupLocalData({ entries: normalizedEntries, flashcards: merged.flashcards,
        notebooks: merged.notebooks, customChaptersBySubject: customChaptersRef.current }, createAccountStorageAdapter(runOwnerId));
    } catch (error: any) {
      throw new LocalStudyMigrationError(cc.cloudReceivedLocalFailed, "local_merge_failed", error);
    }
    assertCurrentRuntime(isCurrent, signal);
    entriesRef.current = normalizedEntries;
    flashcardsRef.current = merged.flashcards;
    setEntries(normalizedEntries);
    setFlashcards(merged.flashcards);
    notebooksRef.current = merged.notebooks;
    setNotebooks(merged.notebooks);
    const retainedHistorySessions = await refreshLocalStudyData();
    assertCurrentRuntime(isCurrent, signal);
    return {
      localRecords: buildCloudRecords({
        notebooks: merged.notebooks,
        entries: normalizedEntries,
        flashcards: merged.flashcards,
        historySessions: retainedHistorySessions,
      }),
      changes,
    };
  }, [historyPruneAcknowledged, ownerId, refreshLocalStudyData, scheduleHistoryDeletionTombstones]);

  const value = {
    ownerId,
    historyOwnerId,
    ready,
    entries,
    setEntries,
    flashcards,
    setFlashcards,
    customChaptersBySubject,
    setCustomChaptersBySubject,
    notebooks,
    lastNotebookId,
    problemText,
    setProblemText,
    chatInput,
    setChatInput,
    historySessions: historyStore.historySessions,
    setHistorySessions: historyStore.setHistorySessions,
    historyReady: historyStore.historyReady,
    setHistoryReady: historyStore.setHistoryReady,
    historyPruneTotal: historyStore.historyPruneTotal,
    setHistoryPruneTotal: historyStore.setHistoryPruneTotal,
    historyPruneAcknowledged,
    setHistoryPruneAcknowledged,
    localStorageStats: historyStore.localStorageStats,
    localStorageError: manualError || loadError || historyStore.historyError,
    setLocalStorageError: setManualError,
    refreshLocalStudyData,
    scheduleHistoryDeletionTombstones,
    persistEntries,
    persistFlashcards,
    persistCustomChapters,
    persistNotebooks,
    persistLastNotebook,
    replaceStudyCollections,
    markRestoredEntryIds,
    applyCloudRemoteRecords,
    readLocalRecords,
    isCurrentOwner,
    historyPruneNoticeKey,
    createAccountStorageAdapter,
    storageStats: getLocalStudyStorageStats,
    localStorageErrorMessage: LOCAL_STORAGE_ERROR,
  };

  return <StudyDataContext.Provider value={value}>{children}</StudyDataContext.Provider>;
}

export function useStudyData() {
  const value = useContext(StudyDataContext);
  if (!value) throw new Error("useStudyData must be used inside StudyDataProvider");
  return value;
}
