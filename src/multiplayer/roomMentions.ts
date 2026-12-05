import { ACCOUNT_LOCAL_STORAGE_KEYS, readAccountStorageValue, writeAccountStorageValue } from "../account/localAccountStorage.ts";
import { mentionedMembers } from "../../shared/multiplayerRound.ts";
import type { RoomView } from "../../shared/multiplayer.ts";
import type { RoomMessage } from "../../shared/multiplayerProtocol.ts";

/** Who an "@" in a room can name, in this order: the host's teacher, every member's teammates, then the other people. */
export type RoomMentionChoice = { id: string; name: string; kind: "teacher" | "teammate" | "member"; owner?: string; gender?: "female" | "male" };

export function roomMentionChoices(room: Pick<RoomView, "teacher" | "members">, ownerId: string): RoomMentionChoice[] {
  const seen = new Set<string>(["teacher"]), choices: RoomMentionChoice[] = [{ id: "teacher", name: room.teacher.name, kind: "teacher" }];
  for (const member of room.members) for (const mate of member.teammates) {
    if (seen.has(mate.id)) continue;
    seen.add(mate.id);
    choices.push({ id: mate.id, name: mate.name, kind: "teammate", owner: member.nickname, gender: mate.gender });
  }
  for (const member of room.members) if (member.userId !== ownerId) choices.push({ id: member.userId, name: member.nickname, kind: "member" });
  return choices;
}

/** Messages from other people that @-name this learner (by nickname) and come after the last one they have read. */
export function unreadMentionSeqs(messages: readonly RoomMessage[], ownerId: string, members: readonly { userId: string; nickname: string }[], lastReadSeq: number): number[] {
  const me = members.filter(member => member.userId === ownerId);
  if (!me.length) return [];
  return messages.filter(message => message.kind === "human" && message.userId !== ownerId && message.seq > lastReadSeq && mentionedMembers(message.text, me).length > 0).map(message => message.seq);
}
export const mentionsMember = (text: string, member: { userId: string; nickname: string }) => mentionedMembers(text, [member]).length > 0;

function readMap(ownerId: string): Record<string, number> {
  try {
    const value = JSON.parse(readAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.multiplayerRead) || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}
/** The highest message number this learner has read in a room, on this device (0 when none). */
export function lastRead(ownerId: string, roomId: string): number {
  const seq = readMap(ownerId)[roomId];
  return typeof seq === "number" && Number.isFinite(seq) && seq > 0 ? seq : 0;
}
export function markRead(ownerId: string, roomId: string, seq: number): number {
  const current = lastRead(ownerId, roomId);
  if (seq <= current) return current;
  const entries = Object.entries({ ...readMap(ownerId), [roomId]: seq }).filter(([, value]) => typeof value === "number").slice(-100);
  try { writeAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.multiplayerRead, JSON.stringify(Object.fromEntries(entries))); } catch { /* best-effort */ }
  return seq;
}
