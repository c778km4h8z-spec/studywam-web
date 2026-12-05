import { ACCOUNT_LOCAL_STORAGE_KEYS, readAccountStorageValue, writeAccountStorageValue } from "../account/localAccountStorage.ts";

/** People this learner blocked: their messages are hidden on this device (the block itself is kept by the server). */
export function hiddenMembers(ownerId: string): string[] {
  try { const value = JSON.parse(readAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.multiplayerHidden) || "[]"); return Array.isArray(value) ? value.filter(item => typeof item === "string") : []; }
  catch { return []; }
}
export function setHidden(ownerId: string, userId: string, hidden: boolean): string[] {
  const next = [...new Set(hidden ? [...hiddenMembers(ownerId), userId] : hiddenMembers(ownerId).filter(id => id !== userId))].slice(-200);
  try { writeAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.multiplayerHidden, JSON.stringify(next)); } catch { /* best-effort */ }
  return next;
}
export function savedNickname(ownerId: string): string {
  try { return readAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.multiplayerNickname) || ""; } catch { return ""; }
}
export function saveNickname(ownerId: string, nickname: string): void {
  try { writeAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.multiplayerNickname, nickname); } catch { /* best-effort */ }
}
