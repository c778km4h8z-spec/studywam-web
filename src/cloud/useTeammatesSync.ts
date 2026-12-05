import { useEffect } from "react";
import { awaitWithAbort, fetchWithAuthRetry } from "../auth/sessionRequest.ts";
import { readAllHistorySessionsRaw, readHistorySessionRaw, TEAMMATES_ROOM_CHANGED, updateTeammateClassroom } from "../localStudyStorage.ts";
import { conversationSyncStorage } from "./conversationStorage.ts";
import { syncTeammates, type TeammatesBaseline, type TeammatesSyncDependencies } from "./teammatesSync.ts";
import { cloudCopy } from "../copy/cloud.ts";
import { validClassroom, type TeammateClassroom } from "../../shared/teammates.ts";
import { isTeammateConversationSession, type TeammateRoster } from "../../shared/teammateRoster.ts";
import { readMateLooks, readRoster, readRosterState, saveMateLooks, saveRoster } from "../teammates/rosterStorage.ts";
import { readTeacherProfile, saveTeacherProfile, teacherProfileUpdatedAt } from "../teammates/teacherProfile.ts";
import { pairOf } from "../../shared/teammateRoster.ts";
import { deleteTeammateConversation, ensureTeammateParent, rosterTargets, teammateConversationId } from "../teammates/teammateConversation.ts";
import { deleteTeammateImages, readTeammateImages, saveTeammateImages } from "../teammates/teammateImages.ts";
import { redactClassroomRecoveries } from "../ai/replyRecoveryStorage.ts";
import { teammateName } from "../teammates/teammateName.ts";

/** Which teammate-page conversation ids the roster has, with a title for each. */
async function conversationIds(roster: TeammateRoster): Promise<Map<string, { target: string; title: string }>> {
  const names = Object.fromEntries(roster.members.map(member => [member.id, { name: member.name }]));
  const entries = await Promise.all(rosterTargets(roster).map(async target => [await teammateConversationId(target), {
    target, title: target.startsWith("grp-") ? roster.groups!.find(group => group.id === target)!.name
      : pairOf(target) ? pairOf(target)!.map(id => teammateName(id, names)).join(" ↔ ") : teammateName(target, names) }] as const));
  return new Map(entries);
}

/** The device side of the teammates cloud: local rooms, roster, pictures (docs/TEAMMATE_CLOUD_PLAN.md). */
export function teammatesLocalDependencies(ownerId: string): Omit<TeammatesSyncDependencies, "writable" | "images" | "signal" | "request" | "upload" | "download"> {
  return {
    ownerId,
    baseline: async (id, value) => (await conversationSyncStorage(ownerId, `tm-baseline:${id}`, value ? { baseline: value } as never : undefined) as { baseline?: TeammatesBaseline }).baseline || {},
    rosterLocal: () => { const teacher = readTeacherProfile(ownerId), { roster, damaged } = readRosterState(ownerId); return { roster, damaged, teacher, teacherUpdatedAt: teacher ? teacherProfileUpdatedAt(ownerId) : null }; },
    looksLocal: () => readMateLooks(ownerId),
    applyLooks: async (looks, updatedAt) => { saveMateLooks(ownerId, looks, { stamp: false, updatedAt }); },
    applyRoster: async (roster, teacher) => {
      if (roster) {
        const before = await conversationIds(readRoster(ownerId)), after = await conversationIds(roster);
        saveRoster(ownerId, roster, { stamp: false });
        // A teammate or group removed on another device takes its conversation with it here too.
        for (const [id, { target }] of before) if (!after.has(id)) await deleteTeammateConversation(ownerId, target as never);
      }
      if (teacher) saveTeacherProfile(ownerId, teacher.profile, teacher.updatedAt || new Date().toISOString());
    },
    listRooms: async () => {
      const allowed = await conversationIds(readRoster(ownerId));
      return (await readAllHistorySessionsRaw(ownerId))
        .filter(session => !session.summaryOnly && validClassroom(session.teammates) && (!isTeammateConversationSession(session) || allowed.has(String(session.id))))
        .map(session => ({ sessionId: String(session.id), room: session.teammates as TeammateClassroom }));
    },
    readRoom: async sessionId => {
      let session = await readHistorySessionRaw(ownerId, sessionId);
      if (!session) {
        // Teammate-page conversations of current targets are created here; study sessions arrive through their own sync.
        const target = (await conversationIds(readRoster(ownerId))).get(sessionId);
        if (!target) return null;
        await ensureTeammateParent(ownerId, sessionId, target.title);
        session = await readHistorySessionRaw(ownerId, sessionId);
      }
      return session && !session.summaryOnly ? { room: validClassroom(session.teammates) ? session.teammates : null } : null;
    },
    writeRoom: async (sessionId, expected, next) => {
      if (expected && expected.epoch === next.epoch) { await updateTeammateClassroom(ownerId, sessionId, expected, () => next); return; }
      if (expected) {
        // Another device started this conversation over: the old one, its pictures and pending receipts go.
        await updateTeammateClassroom(ownerId, sessionId, expected, () => null);
        await redactClassroomRecoveries(ownerId, sessionId, expected.epoch);
        await deleteTeammateImages(ownerId, sessionId, new Set(next.messages.map(message => message.id)));
      }
      await updateTeammateClassroom(ownerId, sessionId, null, () => next);
    },
    readImages: (sessionId, messageId) => readTeammateImages(ownerId, sessionId, messageId),
    saveImages: (sessionId, messageId, images) => saveTeammateImages(ownerId, sessionId, messageId, images),
  };
}

/** Same gate as the conversation cloud: enabled with cloud backup, writable from Plus, pictures from Pro. */
export function useTeammatesSync({ enabled, ownerId, accessToken, images, writable, getSession, onAuthFailure }: {
  enabled: boolean; ownerId: string; accessToken: string; images: boolean; writable: boolean; getSession: any; onAuthFailure: any;
}) {
  useEffect(() => {
    if (!enabled || !ownerId || !accessToken) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined, running: Promise<void> | null = null, again = false, unsupported = false;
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
    const d: TeammatesSyncDependencies = {
      ...teammatesLocalDependencies(ownerId), writable, images, signal: abort.signal,
      request: async body => awaitWithAbort((await fetchResponse("", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json(), abort.signal),
      upload: async (hash, blob) => {
        const result = await (await fetchResponse(`?asset=${hash}`, { method: "PUT", headers: { "Content-Type": blob.type }, body: blob })).json();
        if (!result.ok || result.hash !== hash) throw new Error(cloudCopy.imageNotConfirmed);
      },
      download: async hash => (await fetchResponse(`?asset=${hash}`, { method: "GET" })).blob(),
    };
    const work = async () => {
      do {
        again = false;
        try {
          const errors = await syncTeammates(d);
          // Failed items stay local and are retried next round; nothing is shown as saved that was not.
          if (errors.length) console.warn("teammates sync", errors.map(({ id, error }) => `${id}: ${(error as any)?.reason || (error as Error)?.message}`));
        }
        catch (error: any) {
          // A Worker without the teammates actions: keep everything on this device, quietly.
          if (error?.reason === "unknown_action" || error?.reason === "invalid_conversation_id") unsupported = true;
          else if (!abort.signal.aborted) throw error;
        }
      } while (again && !abort.signal.aborted && !unsupported);
    };
    const flush = () => {
      if (unsupported || abort.signal.aborted) return;
      if (running) { again = true; return; }
      running = (globalThis.navigator?.locks
        ? navigator.locks.request(`studywam-teammates:${ownerId}`, { signal: abort.signal }, work)
        : work()).catch(() => {}).finally(() => { running = null; });
    };
    // A round already scheduled is not pushed back by further events, so a stream of changes cannot starve it.
    const schedule = () => { if (timer === undefined) timer = setTimeout(() => { timer = undefined; flush(); }, 2000); };
    const onRoom = (event: Event) => { if ((event as CustomEvent).detail?.ownerId === ownerId) schedule(); };
    const events = ["online", "focus", "studywam:teammates-roster-changed", "studywam:teacher-profile-changed"];
    schedule();
    events.forEach(name => window.addEventListener(name, schedule));
    window.addEventListener(TEAMMATES_ROOM_CHANGED, onRoom);
    const interval = setInterval(() => { if (document.visibilityState === "visible") schedule(); }, 30_000);
    return () => {
      abort.abort(); clearTimeout(timer); timer = undefined; clearInterval(interval);
      events.forEach(name => window.removeEventListener(name, schedule));
      window.removeEventListener(TEAMMATES_ROOM_CHANGED, onRoom);
    };
  }, [enabled, ownerId, accessToken, images, writable, getSession, onAuthFailure]);
}
