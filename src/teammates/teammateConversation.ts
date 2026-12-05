import { emptyClassroom, validClassroom, type TeammateClassroom } from "../../shared/teammates.ts";
import { pairTarget, type TeammateConversationTarget } from "../../shared/teammateRoster.ts";
import { deleteHistorySession, readHistorySessionRaw, saveHistorySession, updateTeammateClassroom } from "../localStudyStorage.ts";
import { redactClassroomRecoveries } from "../ai/replyRecoveryStorage.ts";
import { deleteTeammateImages } from "./teammateImages.ts";

/** Stable record id per conversation target; the owner scope is applied by local storage. */
export async function teammateConversationId(target: TeammateConversationTarget): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`teammates:${target}`)));
  return `mates-${[...hash].slice(0, 16).map(n => n.toString(16).padStart(2, "0")).join("")}`;
}

export async function readTeammateConversation(ownerId: string, target: TeammateConversationTarget): Promise<TeammateClassroom | null> {
  const parent = await readHistorySessionRaw(ownerId, await teammateConversationId(target));
  return validClassroom(parent?.teammates) ? parent.teammates : null;
}

/** Creates the conversation's parent record on first use, so contributions and reply recovery have a home. */
export async function ensureTeammateConversation(ownerId: string, target: TeammateConversationTarget, title: string): Promise<{ sessionId: string; room: TeammateClassroom }> {
  const sessionId = await teammateConversationId(target);
  const existing = await readTeammateConversation(ownerId, target);
  if (existing) return { sessionId, room: existing };
  if (!await readHistorySessionRaw(ownerId, sessionId)) {
    await saveHistorySession({ ownerId, id: sessionId, historyType: "chat", subject: "general", title, problem: "", messages: [], teammates: emptyClassroom() }, { prune: false });
  }
  const room = await readTeammateConversation(ownerId, target)
    || (await updateTeammateClassroom(ownerId, sessionId, null, () => emptyClassroom()))!;
  return { sessionId, room };
}

/** "New conversation": the old discussion and its pending reply are discarded; a fresh room starts. */
export async function resetTeammateConversation(ownerId: string, sessionId: string, room: TeammateClassroom): Promise<TeammateClassroom> {
  if (room.pending) throw new Error("teammate_changed");
  await updateTeammateClassroom(ownerId, sessionId, room, () => null);
  await redactClassroomRecoveries(ownerId, sessionId, room.epoch);
  await deleteTeammateImages(ownerId, sessionId);
  return (await updateTeammateClassroom(ownerId, sessionId, null, () => emptyClassroom(new Date().toISOString())))!;
}

/** A removed teammate's private conversation goes with it. */
export async function deleteTeammateConversation(ownerId: string, target: TeammateConversationTarget): Promise<void> {
  await deleteHistorySession(ownerId, await teammateConversationId(target));
}

/** Every conversation target the roster currently has: the teacher, each group, each teammate, and the private
 * conversation of every pair among them (a removed teammate's pairs drop out, so their conversations go too). */
export const rosterTargets = (roster: { members: { id: `mate-${string}` }[]; groups?: { id: `grp-${string}` }[] }): TeammateConversationTarget[] => {
  const people = ["teacher", ...roster.members.map(member => member.id)];
  const pairs = people.flatMap((a, i) => people.slice(i + 1).map(b => pairTarget(a, b)));
  return ["teacher", ...(roster.groups || []).map(group => group.id), ...roster.members.map(member => member.id), ...pairs];
};

/** Cloud restore: the conversation's parent record without any room, so the cloud's room is adopted as it is. */
export async function ensureTeammateParent(ownerId: string, sessionId: string, title: string): Promise<void> {
  if (await readHistorySessionRaw(ownerId, sessionId)) return;
  await saveHistorySession({ ownerId, id: sessionId, historyType: "chat", subject: "general", title, problem: "", messages: [] }, { prune: false });
}
