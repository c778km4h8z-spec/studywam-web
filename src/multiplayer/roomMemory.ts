import { ACCOUNT_LOCAL_STORAGE_KEYS, readAccountStorageValue, writeAccountStorageValue } from "../account/localAccountStorage.ts";
import { MATE_STATE_LIMITS, parseMateState } from "../../shared/mateState.ts";
import { applyRosterState, type TeammateRoster } from "../../shared/teammateRoster.ts";
import type { RoomMemory } from "../../shared/multiplayerProtocol.ts";

/** What a learner's own teammates noted in a room (their state blocks, sent to that learner only) goes into the
 * learner's roster on this device: only the things to remember, each marked as coming from a room, each once. The rest
 * of a state block (level, reading of the learner) stays out: a room is a different, shared setting. */

const KEPT = 500;
function merged(ownerId: string): string[] {
  try { const value = JSON.parse(readAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.multiplayerMemory) || "[]"); return Array.isArray(value) ? value.filter(item => typeof item === "string") : []; }
  catch { return []; }
}
export function mergeRoomMemory(roster: TeammateRoster, roomId: string, items: readonly RoomMemory[], done: readonly string[], note: string, options: { remember?: boolean } = {}): { roster: TeammateRoster; done: string[] } {
  const seen = new Set(done), next = [...done];
  let result = roster;
  for (const item of items) {
    const key = `${roomId}:${item.seq}`;
    if (seen.has(key)) continue;
    seen.add(key); next.push(key);
    const update = parseMateState(item.state);
    if (!update?.remember.length || !roster.members.some(member => member.id === item.speaker)) continue;
    const remember = update.remember.map(text => `[${note}] ${text}`.slice(0, MATE_STATE_LIMITS.item));
    result = applyRosterState(result, item.speaker, { remember }, undefined, options);
  }
  return { roster: result, done: next.slice(-KEPT) };
}
/** Applies the items to the stored roster; returns whether anything new was kept. */
export function storeRoomMemory(ownerId: string, roomId: string, items: readonly RoomMemory[], note: string,
  roster: { read: (ownerId: string) => TeammateRoster; save: (ownerId: string, roster: TeammateRoster) => void }, options: { remember?: boolean } = {}): boolean {
  const done = merged(ownerId), result = mergeRoomMemory(roster.read(ownerId), roomId, items, done, note, options);
  if (result.done.length === done.length && result.done.every((key, index) => key === done[index])) return false;
  try { roster.save(ownerId, result.roster); } catch { return false; }
  try { writeAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.multiplayerMemory, JSON.stringify(result.done)); } catch { /* best-effort */ }
  return true;
}
