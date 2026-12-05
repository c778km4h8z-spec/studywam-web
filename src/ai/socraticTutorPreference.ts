import { useCallback, useSyncExternalStore } from "react";
import { ACCOUNT_LOCAL_STORAGE_KEYS, readAccountStorageValue, writeAccountStorageValue } from "../account/localAccountStorage.ts";

let owner: string | null = null;
let current = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());

function read(ownerId: string): boolean {
  try { return readAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.socraticTutorMode) === "on"; }
  catch { return false; }
}

export function bindSocraticTutorOwner(ownerId: string | null | undefined) {
  const next = ownerId || null;
  if (next === owner) return;
  owner = next;
  current = owner ? read(owner) : false;
  notify();
}

export function currentSocraticTutorChoice(): boolean { return current; }

export function setSocraticTutorChoice(value: boolean) {
  current = value;
  if (owner) {
    try { writeAccountStorageValue(owner, ACCOUNT_LOCAL_STORAGE_KEYS.socraticTutorMode, value ? "on" : "off"); }
    catch { /* Preference persistence is optional; the current session still works. */ }
  }
  notify();
}

/** Old local/cloud messages without a choice follow the current account preference. */
export function socraticTutorForTurn(messages: ReadonlyArray<{ role?: string; socraticTutor?: unknown }>, override?: unknown): boolean {
  if (typeof override === "boolean") return override;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "user") continue;
    return typeof message.socraticTutor === "boolean" ? message.socraticTutor : current;
  }
  return current;
}

export function useSocraticTutorChoice(): [boolean, (value: boolean) => void] {
  const value = useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, () => current, () => false);
  return [value, useCallback((next: boolean) => setSocraticTutorChoice(next), [])];
}
