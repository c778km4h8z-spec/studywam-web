import { useEffect, useRef } from "react";
import { awaitWithAbort, fetchWithAuthRetry } from "../auth/sessionRequest.ts";
import { getWrongBookImage, readAllHistorySessionsRaw, restoreCloudConversation, readHistorySessionRaw, cacheCloudHistorySummary, evictCloudHistoryBody, deletedHistorySessionIds, deleteHistorySession, confirmHistoryCloudDeletion } from "../localStudyStorage.ts";
import { conversationSyncStorage, archiveConversationConflict } from "./conversationStorage.ts";
import { restoreConversation, syncConversations, type ConversationSyncDependencies } from "./conversationSync.ts";
import { cloudCopy } from "../copy/cloud.ts";
import { isTeammateConversationSession } from "../../shared/teammateRoster.ts";

export function useConversationSync({ enabled, ownerId, accessToken, images, writable, getSession, onAuthFailure, sessions, refresh, cloud }: any) {
  const scheduleRef = useRef<null | (() => void)>(null);
  useEffect(() => {
    if (!enabled || !ownerId || !accessToken) {
      cloud.setConversationState({ phase: "disabled", errors: [] });
      cloud.registerConversationSync(null);
      cloud.registerConversationRestore?.(null);
      return;
    }
    const abort = new AbortController();
    cloud.setConversationState({ phase: "pending", ownerId, errors: [], images });
    let running: Promise<void> | null = null;
    let timer: ReturnType<typeof setTimeout>;
    let changed = false;
    let restored = false;
    const fetchResponse = async (suffix: string, init: RequestInit) => {
      const response = await fetchWithAuthRetry(`/api/conversations${suffix}`, {
        ...init, headers: Object.fromEntries(new Headers(init.headers).entries()), accessToken, getSession, onAuthFailure,
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(45_000)]),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw Object.assign(new Error(result.error || cloudCopy.syncFailedKept), { reason: result.reason, status: response.status });
      }
      return response;
    };
    const d: ConversationSyncDependencies = {
      ownerId, images, writable, signal: abort.signal,
      // Teammates-page conversations stay on this device.
      listLocal: async () => (await readAllHistorySessionsRaw(ownerId)).filter(session => !isTeammateConversationSession(session)),
      summary: async row => {
        if (await cacheCloudHistorySummary(ownerId, { ...(row.summary || {}), ...(row.summary ? { cloudSummaryComplete: true } : {}), id: row.conversation_id, updatedAt: row.updated_at })) restored = true;
      },
      pendingDeletes: () => deletedHistorySessionIds(ownerId),
      confirmDelete: id => confirmHistoryCloudDeletion(ownerId, id),
      deleted: async id => {
        if (await readHistorySessionRaw(ownerId, id)) { await deleteHistorySession(ownerId, id); restored = true; }
        await confirmHistoryCloudDeletion(ownerId, id);
      },
      evict: async expected => {
        const evicted = await evictCloudHistoryBody(ownerId, expected);
        if (evicted) restored = true;
        return evicted;
      },
      getImage: async id => (await getWrongBookImage(ownerId, id))?.blob || null,
      state: (id, value) => conversationSyncStorage(ownerId, id, value),
      request: async body => awaitWithAbort((await fetchResponse("", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json(), abort.signal),
      upload: async (hash, blob) => {
        const result = await (await fetchResponse(`?asset=${hash}`, { method: "PUT", headers: { "Content-Type": blob.type }, body: blob })).json();
        if (!result.ok || result.hash !== hash) throw new Error(cloudCopy.imageNotConfirmed);
      },
      download: async hash => (await fetchResponse(`?asset=${hash}`, { method: "GET" })).blob(),
      restore: async (expected, session, restoredImages) => {
        abort.signal.throwIfAborted();
        await restoreCloudConversation({ ownerId, expected, session, images: restoredImages });
        restored = true;
      },
    };
    const resolveConflict = async (id: string) => {
      // Caller explicitly chooses this operation. Preserve a full recoverable local
      // snapshot before adopting another base, then discard stale runtime state by reload.
      await running?.catch(() => {});
      const local = (await d.listLocal()).find(s => s.id === id) || null;
      const localImages: { id: string; blob: Blob }[] = [];
      for (const message of local?.messages || []) for (const imageId of message.imageIds || []) {
        const blob = await d.getImage(imageId);
        if (blob) localImages.push({ id: imageId, blob });
      }
      await archiveConversationConflict(ownerId, id, { session: local, images: localImages, sync: await d.state(id), archivedAt: new Date().toISOString() });
      abort.signal.throwIfAborted();
      await restoreConversation(d, id, local);
      abort.signal.throwIfAborted();
      window.location.reload();
    };
    const flush = (): Promise<void> => {
      clearTimeout(timer);
      if (running) { changed = true; return running; }
      const work = async () => {
        do {
          changed = false;
          cloud.setConversationState({ phase: "syncing", errors: [] });
          const errors = await syncConversations(d);
          abort.signal.throwIfAborted();
          if (restored) { restored = false; await refresh(); }
          cloud.setConversationState({ phase: errors.length ? "error" : changed ? "pending" : "saved", errors, resolveConflict, ownerId, at: Date.now(), images });
          if (errors.length) throw new Error(cloudCopy.partialSeeHistory);
        } while (changed && !abort.signal.aborted);
      };
      // Serialize tabs sharing this account's durable retry store where Web Locks
      // are available; device-to-device arbitration remains the database CAS.
      running = (globalThis.navigator?.locks
        ? navigator.locks.request(`studywam-conversations:${ownerId}`, { signal: abort.signal }, work)
        : work()).catch(error => {
        if (!abort.signal.aborted) cloud.setConversationState((previous: any) => previous.phase === "error" ? previous : { phase: "error", errors: [{ id: "", error }], resolveConflict, ownerId });
        throw error;
      }).finally(() => { running = null; });
      return running;
    };
    const schedule = () => {
      changed = true;
      if (running) return;
      clearTimeout(timer);
      cloud.setConversationState((previous: any) => ({ ...previous, phase: "pending" }));
      timer = setTimeout(() => { void flush().catch(() => {}); }, 1000);
    };
    const hydrate = async (id: string) => {
      // Serialize with pending upload/CAS work before taking the local restore snapshot.
      await running?.catch(() => {});
      abort.signal.throwIfAborted();
      const work = async () => {
        const local = await readHistorySessionRaw(ownerId, id);
        if (!local) throw new Error(cloudCopy.cloudMissing);
        if (!local.summaryOnly) return local;
        await restoreConversation(d, id, local);
        abort.signal.throwIfAborted();
        await refresh();
        return await readHistorySessionRaw(ownerId, id);
      };
      return globalThis.navigator?.locks
        ? navigator.locks.request(`studywam-conversations:${ownerId}`, { signal: abort.signal }, work) : work();
    };
    cloud.registerConversationRestore?.(hydrate);
    scheduleRef.current = schedule;
    cloud.registerConversationSync(flush);
    schedule();
    window.addEventListener("online", schedule);
    window.addEventListener("focus", schedule);
    const interval = setInterval(() => { if (document.visibilityState === "visible") schedule(); }, 30_000);
    return () => {
      abort.abort();
      clearTimeout(timer);
      clearInterval(interval);
      window.removeEventListener("online", schedule);
      window.removeEventListener("focus", schedule);
      scheduleRef.current = null;
      cloud.registerConversationSync(null);
      cloud.registerConversationRestore?.(null);
      cloud.setConversationState({ phase: "disabled", errors: [] });
    };
  }, [enabled, ownerId, accessToken, images, writable, getSession, onAuthFailure, refresh, cloud.registerConversationSync, cloud.registerConversationRestore, cloud.setConversationState]);
  useEffect(() => { scheduleRef.current?.(); }, [sessions]);
}
