import { cloudCopy } from "../copy/cloud.ts";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createCloudStudySync } from "../cloudStudySync.ts";
import {
  retryWrongBookCloudDeletes,
  syncWrongBookCloudImages,
} from "../cloudWrongBookImages.ts";
import { getWrongBookImage, saveWrongBookImage } from "../localStudyStorage.ts";

export const EMPTY_CLOUD_SYNC_STATE = Object.freeze({
  pendingCount: 0,
  permanentCount: 0,
  payloadTooLargeCount: 0,
  lastSyncAt: null,
  lastPullAt: null,
  lastError: null,
});

const CloudSyncControllerContext = createContext<any>(null);

function abortReason(signal: AbortSignal | null | undefined) {
  return signal?.reason || new Error("Request aborted");
}

/**
 * Own the text-record controller for the whole account runtime. The deferred
 * teardown is intentional: React StrictMode runs effect cleanup/setup once in
 * development, and a same-runtime replay must not destroy the controller that
 * the second setup is about to reuse.
 */
export function useCloudSyncController() {
  const [state, setState] = useState<any>(EMPTY_CLOUD_SYNC_STATE);
  const mountedRef = useRef(true);
  const destroyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const controllerRef = useRef<any>(null);
  const conversationRunnerRef = useRef<null | (() => Promise<void>)>(null);
  const conversationRestoreRef = useRef<null | ((id: string) => Promise<any>)>(null);
  const [conversationState, setConversationState] = useState<any>({ phase: "disabled", errors: [] });

  if (!controllerRef.current) {
    controllerRef.current = (createCloudStudySync as any)({
      onStateChange: (nextState: any) => {
        if (mountedRef.current) setState(nextState);
      },
    });
  }

  const controller = controllerRef.current;

  useEffect(() => {
    mountedRef.current = true;
    if (destroyTimerRef.current) {
      clearTimeout(destroyTimerRef.current);
      destroyTimerRef.current = null;
    }
    return () => {
      mountedRef.current = false;
      const timer = setTimeout(() => {
        if (destroyTimerRef.current !== timer) return;
        destroyTimerRef.current = null;
        controller.destroy();
      }, 0);
      destroyTimerRef.current = timer;
    };
  }, [controller]);

  const configure = useCallback((config: any) => controller.update(config), [controller]);
  const schedule = useCallback((records: any[]) => controller.schedule(records), [controller]);
  const start = useCallback(() => controller.start(), [controller]);
  const stop = useCallback(() => controller.stop(), [controller]);
  const flush = useCallback(async () => {
    const conversationRunner = conversationRunnerRef.current;
    await controller.flush();
    if (conversationRunner === conversationRunnerRef.current) await conversationRunner?.();
  }, [controller]);
  const registerConversationSync = useCallback((runner: null | (() => Promise<void>)) => {
    conversationRunnerRef.current = runner;
  }, []);
  const registerConversationRestore = useCallback((restore: null | ((id: string) => Promise<any>)) => {
    conversationRestoreRef.current = restore;
  }, []);
  const restoreConversation = useCallback(async (id: string) => {
    const restore = conversationRestoreRef.current;
    if (!restore) throw new Error(cloudCopy.syncFailedKept);
    return restore(id);
  }, []);
  const getStatus = useCallback(() => controller.getStatus(), [controller]);
  const retryFailed = useCallback(() => controller.retryFailed(), [controller]);
  const destroy = useCallback(() => controller.destroy(), [controller]);

  return {
    controller,
    state,
    configure,
    schedule,
    start,
    stop,
    flush,
    getStatus,
    retryFailed,
    destroy,
    registerConversationSync,
    registerConversationRestore,
    restoreConversation,
    conversationState,
    setConversationState,
  };
}

export function CloudSyncControllerProvider({ children }: { children: ReactNode }) {
  const value = useCloudSyncController();
  return (
    <CloudSyncControllerContext.Provider value={value}>
      {children}
    </CloudSyncControllerContext.Provider>
  );
}

export function useCloudSyncRuntime() {
  const value = useContext(CloudSyncControllerContext);
  if (!value) throw new Error("useCloudSyncRuntime must be used inside CloudSyncControllerProvider");
  return value;
}

export function useOptionalCloudSyncRuntime() { return useContext(CloudSyncControllerContext); }

/**
 * The wrong-book image path is deliberately separate from text cloud records,
 * but it shares the account-runtime cancellation boundary.
 */
export function useWrongBookImageSyncController({
  enabled = false,
  userId,
  accessToken,
  entries = [],
  getSession,
  onAuthFailure,
  onRestored,
  onError,
}: {
  enabled?: boolean;
  userId?: string;
  accessToken?: string;
  entries?: any[];
  getSession?: any;
  onAuthFailure?: (() => void) | null;
  onRestored?: ((entryIds: string[], userId: string) => void) | null;
  onError?: ((error: any) => void) | null;
}) {
  const runRef = useRef<any>(null);

  useEffect(() => {
    const run = {
      userId: String(userId || "").trim(),
      accessToken: String(accessToken || ""),
      controller: new AbortController(),
    };
    runRef.current = run;
    if (!enabled || !run.userId || !run.accessToken) {
      return () => {
        run.controller.abort();
        if (runRef.current === run) runRef.current = null;
      };
    }

    const isCurrent = () => runRef.current === run && !run.controller.signal.aborted;
    const timer = setTimeout(() => {
      void syncWrongBookCloudImages({
        userId: run.userId,
        entries,
        getImage: (imageId) => getWrongBookImage(run.userId, imageId),
        saveImage: ({ id, blob }) => saveWrongBookImage({ ownerId: run.userId, id, blob }),
        options: {
          accessToken: run.accessToken,
          getSession,
          signal: run.controller.signal,
          onAuthFailure: () => {
            if (isCurrent()) onAuthFailure?.();
          },
        },
      })
        .then((result) => {
          if (!isCurrent() || result.restoredEntryIds.length === 0) return;
          onRestored?.(result.restoredEntryIds, run.userId);
        })
        .catch((error) => {
          if (!isCurrent() || error?.name === "AbortError") return;
          if (error?.reason !== "wrong_book_image_cloud_plan_required") onError?.(error);
        });
    }, 1000);

    return () => {
      clearTimeout(timer);
      run.controller.abort();
      if (runRef.current === run) runRef.current = null;
    };
  }, [accessToken, enabled, entries, getSession, onAuthFailure, onError, onRestored, userId]);

  // Deletion retries are not controlled by opt-in/entitlement, but they are
  // still account-scoped and must stop with the old account.
  useEffect(() => {
    const ownerId = String(userId || "").trim();
    const token = String(accessToken || "");
    if (!ownerId || !token) return undefined;
    const controller = new AbortController();
    const options = {
      accessToken: token,
      getSession,
      signal: controller.signal,
      onAuthFailure: () => {
        if (!controller.signal.aborted) onAuthFailure?.();
      },
    };
    const retryDeletes = () => {
      void retryWrongBookCloudDeletes(ownerId, options);
    };
    retryDeletes();
    window.addEventListener("online", retryDeletes);
    return () => {
      controller.abort(abortReason(controller.signal));
      window.removeEventListener("online", retryDeletes);
    };
  }, [accessToken, getSession, onAuthFailure, userId]);
}
