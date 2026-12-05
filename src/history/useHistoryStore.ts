import { useCallback, useEffect, useRef, useState } from "react";
import {
  getLocalStudyStorageStats,
  listHistorySessions,
} from "../localStudyStorage.ts";
import { historyCopy } from "../copy/history.ts";

export type HistorySession = Record<string, any>;
export type HistoryPrunedHandler = (sessions: HistorySession[]) => void;

export function historyPruneNoticeKey(ownerId: unknown) {
  return `studywam-history-prune-notice-v1:${ownerId || "anonymous"}`;
}

export function readHistoryPruneAcknowledged(ownerId: unknown) {
  try {
    return localStorage.getItem(historyPruneNoticeKey(ownerId)) === "done";
  } catch {
    // Private browsing/storage failures should not make history grow without a limit.
    return true;
  }
}

/**
 * A small identity guard shared by the history runtime and its tests. A new
 * generation invalidates all completions belonging to the previous account.
 */
export function createHistoryStoreGuard(ownerId: unknown = "") {
  const normalizedOwnerId = String(ownerId || "").trim();
  let generation = 0;
  return {
    nextGeneration() {
      generation += 1;
      return generation;
    },
    isCurrent(candidateGeneration: number) {
      return candidateGeneration === generation;
    },
    ownerId: normalizedOwnerId,
  };
}

export interface HistoryStoreOptions {
  ownerId: string;
  pruneAcknowledged: boolean;
  onPruned?: HistoryPrunedHandler;
}

export function useHistoryStore({ ownerId, pruneAcknowledged, onPruned }: HistoryStoreOptions) {
  const [historySessions, setHistorySessions] = useState<HistorySession[]>([]);
  const [historyReady, setHistoryReady] = useState(false);
  const [historyPruneTotal, setHistoryPruneTotal] = useState(0);
  const [localStorageStats, setLocalStorageStats] = useState<any>(null);
  const [historyError, setHistoryError] = useState("");
  const generationRef = useRef(0);

  const refresh = useCallback(async () => {
    const runOwnerId = String(ownerId || "").trim();
    const runGeneration = generationRef.current;
    const isCurrent = () => (
      generationRef.current === runGeneration
      && runOwnerId === String(ownerId || "").trim()
    );

    if (!runOwnerId) {
      if (isCurrent()) {
        setHistorySessions([]);
        setLocalStorageStats(null);
        setHistoryPruneTotal(0);
        setHistoryError("");
        setHistoryReady(true);
      }
      return [];
    }

    try {
      const sessions = await listHistorySessions(runOwnerId, {
        onPruned: (pruned: HistorySession[]) => {
          if (isCurrent()) onPruned?.(pruned);
        },
        prune: pruneAcknowledged,
      });
      if (!isCurrent()) return [];

      setHistoryPruneTotal(0);

      const stats = await getLocalStudyStorageStats(runOwnerId);
      if (!isCurrent()) return [];
      setHistorySessions(sessions);
      setLocalStorageStats(stats);
      setHistoryError("");
      return sessions;
    } catch {
      if (isCurrent()) setHistoryError(historyCopy.loadFailed);
      return [];
    } finally {
      if (isCurrent()) setHistoryReady(true);
    }
  }, [onPruned, ownerId, pruneAcknowledged]);

  useEffect(() => {
    const nextGeneration = generationRef.current + 1;
    generationRef.current = nextGeneration;
    setHistoryReady(false);
    setHistorySessions([]);
    setHistoryPruneTotal(0);
    setLocalStorageStats(null);
    setHistoryError("");
    void refresh();

    return () => {
      if (generationRef.current === nextGeneration) generationRef.current += 1;
    };
  }, [refresh]);

  return {
    historySessions,
    setHistorySessions,
    historyReady,
    setHistoryReady,
    historyPruneTotal,
    setHistoryPruneTotal,
    historyError,
    localStorageStats,
    refresh,
    generationRef,
  };
}
