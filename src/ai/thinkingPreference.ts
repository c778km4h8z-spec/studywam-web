import { useCallback, useSyncExternalStore } from "react";
import {
  ACCOUNT_LOCAL_STORAGE_KEYS,
  readAccountStorageValue,
  writeAccountStorageValue,
} from "../account/localAccountStorage.ts";

/**
 * 深度思考开关（按账号记住上次选择，默认关闭）。
 *
 * 发送时由各个会话 hook 读取 currentThinkingChoice() 并记到这一轮学生消息上；
 * 请求从消息上取值，重试重发同一条消息，所以沿用同一设置。
 */
let owner: string | null = null;
let current = false;
const listeners = new Set<() => void>();

function read(ownerId: string): boolean {
  try { return readAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.thinkingMode) === "on"; }
  catch { return false; }
}

/** 账号切换时重新读取；没有登录时回到默认关闭。 */
export function bindThinkingOwner(ownerId: string | null | undefined) {
  const next = ownerId || null;
  if (next === owner) return;
  owner = next;
  current = owner ? read(owner) : false;
  listeners.forEach((listener) => listener());
}

export function currentThinkingChoice(): boolean {
  return current;
}

export function setThinkingChoice(value: boolean) {
  current = value;
  if (owner) {
    try { writeAccountStorageValue(owner, ACCOUNT_LOCAL_STORAGE_KEYS.thinkingMode, value ? "on" : "off"); } catch { /* 只影响下次打开时的默认值 */ }
  }
  listeners.forEach((listener) => listener());
}

/** 消息上记录的这一轮选择；没有记录（如从云端恢复的旧消息）时用当前开关。 */
export function thinkingForTurn(messages: ReadonlyArray<{ role?: string; thinking?: unknown }>): boolean {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "user") continue;
    return typeof message.thinking === "boolean" ? message.thinking : current;
  }
  return current;
}

export function useThinkingChoice(): [boolean, (value: boolean) => void] {
  const value = useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    () => current,
    () => false,
  );
  return [value, useCallback((next: boolean) => setThinkingChoice(next), [])];
}
