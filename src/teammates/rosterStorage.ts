import { useEffect, useState } from "react";
import { addRosterMember, emptyRoster, salvageTeammateRoster, validTeammateRoster, type TeammateRoster } from "../../shared/teammateRoster.ts";
import type { TeammateGender } from "../../shared/teammateIds.ts";
import { cleanMateLooks, type MateLook, type MateLooks } from "../../shared/mateLook.ts";
import { setStoredLooks } from "./storedLooks.ts";
import { ACCOUNT_LOCAL_STORAGE_KEYS, readAccountStorageValue, writeAccountStorageValue } from "../account/localAccountStorage.ts";

/** The learner's AI teammates, per account on this device. Edited on the teammates page. */
const CHANGED = "studywam:teammates-roster-changed";

/** The stored roster and whether it is damaged (present but not valid as a whole). A damaged roster shows what can be
 * salvaged, but is never written over locally or uploaded: it may be a newer app version's roster, still whole in the
 * cloud. Restoring from the cloud (`stamp: false`) replaces it. */
export function readRosterState(ownerId: string): { roster: TeammateRoster; damaged: boolean } {
  if (!ownerId) return { roster: emptyRoster(), damaged: false };
  readMateLooks(ownerId); // fills the avatar registry, so every avatar draws the picked look
  let raw: string | null = null;
  try { raw = readAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.teammatesRoster); } catch { return { roster: emptyRoster(), damaged: false }; }
  if (!raw) return { roster: emptyRoster(), damaged: false };
  let value: unknown = null;
  try { value = JSON.parse(raw); } catch { return { roster: emptyRoster(), damaged: true }; }
  const state = validTeammateRoster(value) ? { roster: value, damaged: false } : { roster: salvageTeammateRoster(value), damaged: true };
  return state;
}

// The looks the learner picked are NOT part of the roster (older app versions reject a roster with an unknown field): they have
// their own local key and their own cloud document, and are merged in by teammate id when drawn.
type StoredLooks = { looks: MateLooks; updatedAt: string | null };

export function readMateLooks(ownerId: string): StoredLooks {
  let result: StoredLooks = { looks: {}, updatedAt: null };
  try {
    const raw = ownerId ? readAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.teammateLooks) : null;
    const value = raw ? JSON.parse(raw) as { looks?: unknown; updatedAt?: unknown } : null;
    if (value) result = { looks: cleanMateLooks(value.looks, Object.keys(value.looks && typeof value.looks === "object" ? value.looks : {})),
      updatedAt: typeof value.updatedAt === "string" && Number.isFinite(Date.parse(value.updatedAt)) ? value.updatedAt : null };
  } catch { /* unreadable: no picked looks */ }
  setStoredLooks(result.looks);
  return result;
}

/** `stamp: false` keeps the given time (looks restored from the cloud). */
export function saveMateLooks(ownerId: string, looks: MateLooks, { stamp = true, updatedAt }: { stamp?: boolean; updatedAt?: string | null } = {}): void {
  if (!ownerId) return;
  const next: StoredLooks = { looks, updatedAt: stamp ? new Date().toISOString() : updatedAt ?? null };
  writeAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.teammateLooks, JSON.stringify(next));
  setStoredLooks(looks);
  window.dispatchEvent(new CustomEvent(CHANGED, { detail: ownerId }));
}

/** Saves one teammate's picked look for the given account (always explicit: no account is guessed from earlier reads). */
export function saveMateLook(memberId: string, look: MateLook, ownerId: string): void {
  const { looks } = readMateLooks(ownerId);
  saveMateLooks(ownerId, { ...looks, [memberId]: look });
}

/** Adds a teammate and stores the face picked for them, both under the given account. Returns the new roster and the member. */
export function addTeammateWithLook(ownerId: string, name: string, gender: TeammateGender, look: MateLook) {
  const roster = addRosterMember(readRoster(ownerId), name, undefined, gender);
  saveRoster(ownerId, roster);
  const member = roster.members.at(-1)!;
  saveMateLook(member.id, look, ownerId);
  return { roster, member };
}

/** A removed teammate takes its picked look with it. Not stamped when nothing is removed. */
function pruneMateLooks(ownerId: string, memberIds: readonly string[]): void {
  const { looks } = readMateLooks(ownerId);
  const kept = cleanMateLooks(looks, memberIds);
  if (Object.keys(kept).length !== Object.keys(looks).length) saveMateLooks(ownerId, kept);
}

export function readRoster(ownerId: string): TeammateRoster {
  return readRosterState(ownerId).roster;
}

/** Every local change stamps the roster; `stamp: false` keeps the given time (a roster restored from the cloud). */
export function saveRoster(ownerId: string, roster: TeammateRoster, { stamp = true }: { stamp?: boolean } = {}): void {
  const next = stamp ? { ...roster, updatedAt: new Date().toISOString() } : roster;
  if (!ownerId || !validTeammateRoster(next)) throw new Error("invalid_teammate_roster");
  if (stamp && readRosterState(ownerId).damaged) throw new Error("teammate_roster_damaged");
  writeAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.teammatesRoster, JSON.stringify(next));
  pruneMateLooks(ownerId, next.members.map(member => member.id));
  window.dispatchEvent(new CustomEvent(CHANGED, { detail: ownerId }));
}

export function useRoster(ownerId: string): TeammateRoster {
  const [roster, setRoster] = useState(() => readRoster(ownerId));
  useEffect(() => {
    const reload = () => setRoster(readRoster(ownerId));
    reload();
    window.addEventListener(CHANGED, reload); window.addEventListener("storage", reload);
    return () => { window.removeEventListener(CHANGED, reload); window.removeEventListener("storage", reload); };
  }, [ownerId]);
  return roster;
}

/** Display names keyed by teammate id, for mentions and message labels. */
export const rosterNames = (roster: TeammateRoster): Record<string, { name: string }> =>
  Object.fromEntries(roster.members.map(member => [member.id, { name: member.name }]));
