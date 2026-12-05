import { useEffect, useRef, useState } from "react";
import {
  activeDurationStorage,
  createActiveStudyDuration,
  createDurationTabId,
  normalizeActiveDuration,
  type DurationStorage,
} from "./activeStudyDuration.ts";

export type ActiveDurationCommit = {
  ownerId: string;
  sessionId: string;
  activeDurationMs: number;
  markStopped: boolean;
  persist?: boolean;
};

type Props = {
  ownerId: string;
  sessionId: string;
  initialDurationMs?: unknown;
  enabled: boolean;
  completed: boolean;
  onCommit: (payload: ActiveDurationCommit) => void;
  /** 仅供行为测试注入；生产环境使用当前标签页的 localStorage。 */
  storage?: DurationStorage | null;
  now?: () => number;
  leaseNow?: () => number;
  tabId?: string;
};

const TICK_MS = 5_000;
const FLUSH_MS = 15_000;

function documentIsVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

export default function useActiveStudyDuration(props: Props) {
  const [activeDurationMs, setActiveDurationMs] = useState(
    normalizeActiveDuration(props.initialDurationMs) || 0,
  );
  const trackerRef = useRef<ReturnType<typeof createActiveStudyDuration> | null>(null);
  const flushRef = useRef<(markStopped?: boolean, persist?: boolean) => number>(() => activeDurationMs);
  const commitRef = useRef(props.onCommit);
  commitRef.current = props.onCommit;
  const tabIdRef = useRef(props.tabId || createDurationTabId());
  const latestPropsRef = useRef(props);
  latestPropsRef.current = props;

  useEffect(() => {
    const { ownerId, sessionId } = props;
    if (!ownerId || !sessionId) {
      trackerRef.current?.close();
      trackerRef.current = null;
      flushRef.current = () => 0;
      setActiveDurationMs(0);
      return undefined;
    }

    const tracker = createActiveStudyDuration({
      ownerId,
      sessionId,
      tabId: tabIdRef.current,
      storage: props.storage === undefined ? activeDurationStorage() : props.storage,
      now: props.now,
      leaseNow: props.leaseNow,
      initialDurationMs: props.initialDurationMs,
      onChange: setActiveDurationMs,
    });
    trackerRef.current = tracker;
    setActiveDurationMs(tracker.getDuration());
    let lastCommitted = tracker.getDuration();

    const commit = (markStopped: boolean, force = false, persist = true) => {
      const value = tracker.pause();
      setActiveDurationMs(value);
      if (force || value > lastCommitted || markStopped) {
        lastCommitted = Math.max(lastCommitted, value);
        commitRef.current({
          ownerId,
          sessionId,
          activeDurationMs: value,
          markStopped,
          persist,
        });
      }
      return value;
    };
    flushRef.current = (markStopped = false, persist = true) => commit(markStopped, true, persist);

    const syncRunningState = () => {
      const latest = latestPropsRef.current;
      const shouldRun = latest.enabled && !latest.completed && documentIsVisible();
      if (shouldRun) {
        tracker.resume();
      } else {
        commit(false);
      }
      setActiveDurationMs(tracker.getDuration());
    };

    const onVisibilityChange = () => {
      if (documentIsVisible()) syncRunningState();
      else commit(false);
    };
    const onPageHide = () => commit(false);
    const onStorage = (event: StorageEvent) => {
      const expectedKey = `studywam-active-duration-lease-v1:${encodeURIComponent(ownerId)}:${encodeURIComponent(sessionId)}`;
      if (event.key === expectedKey) {
        tracker.notifyExternalLeaseChange();
        setActiveDurationMs(tracker.getDuration());
      }
    };

    syncRunningState();
    const tickTimer = setInterval(() => {
      const value = tracker.tick();
      setActiveDurationMs(value);
      if (value - lastCommitted >= FLUSH_MS) {
        // Flush a checkpoint without dropping the visible lease. Reclaim it
        // immediately after pausing so a second tab cannot overlap the write.
        const wasRunning = tracker.isRunning();
        commit(false);
        if (wasRunning && latestPropsRef.current.enabled && !latestPropsRef.current.completed && documentIsVisible()) {
          tracker.resume();
        }
      }
    }, TICK_MS);

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", onPageHide);
      window.addEventListener("storage", onStorage);
    }

    return () => {
      clearInterval(tickTimer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("pagehide", onPageHide);
        window.removeEventListener("storage", onStorage);
      }
      commit(false);
      flushRef.current = () => 0;
      if (trackerRef.current === tracker) trackerRef.current = null;
    };
  }, [props.ownerId, props.sessionId]);

  useEffect(() => {
    const tracker = trackerRef.current;
    if (!tracker) return;
    if (props.enabled && !props.completed && documentIsVisible()) {
      tracker.resume();
      setActiveDurationMs(tracker.getDuration());
    } else {
      flushRef.current(false);
    }
  }, [props.enabled, props.completed]);

  const flush = (markStopped = false, persist = true) => {
    return flushRef.current(markStopped, persist);
  };

  return {
    activeDurationMs,
    pause: flush,
    flush,
  };
}
