import { useCallback, useSyncExternalStore } from "react";
import { ACCOUNT_LOCAL_STORAGE_KEYS, readAccountStorageValue, writeAccountStorageValue } from "../account/localAccountStorage.ts";

let owner: string | null = null;
let selected = false;
let available = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());
const subscribe = (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); };

/** Availability is granted only by a fresh, same-account usage response. */
export function bindSearchOwner(ownerId: string | null | undefined) {
  const next = ownerId || null;
  if (next === owner) return;
  owner = next;
  available = false;
  try { selected = Boolean(owner && readAccountStorageValue(owner, ACCOUNT_LOCAL_STORAGE_KEYS.webSearchMode) === "on"); }
  catch { selected = false; }
  notify();
}

export function setSearchAvailability(ownerId: string, value: boolean) {
  if (!owner || ownerId !== owner || available === value) return;
  available = value;
  notify();
}

export function searchAvailableForUsage(value: Record<string, unknown> | null | undefined): boolean {
  const plan = value?.effectivePlanKey || value?.planKey;
  return value?.webSearchEnabled === true && (value?.unlocked === true
    || ["plus", "pro", "max", "lifetime", "developer"].includes(String(plan)));
}

export function currentSearchChoice(): boolean { return available && selected; }

export function setSearchChoice(value: boolean) {
  if (!owner || !available) return;
  selected = value;
  try { writeAccountStorageValue(owner, ACCOUNT_LOCAL_STORAGE_KEYS.webSearchMode, value ? "on" : "off"); }
  catch { /* This turn remains usable if local preference storage is full. */ }
  notify();
}

/** Missing legacy choices stay off; a retry never adopts a later switch change. */
export function searchForTurn(messages: ReadonlyArray<{ role?: string; webSearch?: unknown }>): boolean {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") return messages[index].webSearch === true;
  }
  return false;
}

export function useSearchAvailability(): boolean {
  return useSyncExternalStore(subscribe, () => available, () => false);
}

export function useSearchChoice(): [boolean, (value: boolean) => void] {
  const value = useSyncExternalStore(subscribe, currentSearchChoice, () => false);
  return [value, useCallback((next: boolean) => setSearchChoice(next), [])];
}
