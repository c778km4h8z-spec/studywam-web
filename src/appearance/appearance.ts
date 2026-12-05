// 外观设置（主题 / 正文字号 / 动效）：本机设置，存 localStorage，不绑账号、不上云。
import { beginThemeTransition } from "../ui/motion.ts";

export type ThemePreference = "auto" | "day" | "night";
export type TextSize = "small" | "medium" | "large";
export type MotionPreference = "system" | "reduce";
export type Appearance = { theme: ThemePreference; textSize: TextSize; motion: MotionPreference };

export const APPEARANCE_STORAGE_KEY = "studywam-appearance";
export const DEFAULT_APPEARANCE: Appearance = { theme: "auto", textSize: "medium", motion: "system" };

export const THEME_PREFERENCES: readonly ThemePreference[] = ["auto", "day", "night"];
export const TEXT_SIZES: readonly TextSize[] = ["small", "medium", "large"];
export const MOTION_PREFERENCES: readonly MotionPreference[] = ["system", "reduce"];

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

/** 逐字段校验；非法字段单独回退默认值。接受 JSON 字符串或已解析的对象。 */
export function parseAppearance(raw: unknown): Appearance {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return { ...DEFAULT_APPEARANCE };
    }
  }
  const source = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  return {
    theme: pick(source.theme, THEME_PREFERENCES, DEFAULT_APPEARANCE.theme),
    textSize: pick(source.textSize, TEXT_SIZES, DEFAULT_APPEARANCE.textSize),
    motion: pick(source.motion, MOTION_PREFERENCES, DEFAULT_APPEARANCE.motion),
  };
}

export function readAppearance(): Appearance {
  try {
    return parseAppearance(window.localStorage?.getItem(APPEARANCE_STORAGE_KEY));
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
}

export function writeAppearance(next: Appearance): void {
  try {
    window.localStorage?.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // 存不下时本次页面仍然生效，下次打开回到默认。
  }
}

/** 主题不写根元素（仍由各外壳的 data-theme 承担）；字号与动效写在根元素上。 */
export function applyAppearanceToDocument(appearance: Appearance, root?: Element | null): void {
  const target = root ?? (typeof document === "undefined" ? null : document.documentElement);
  if (!target) return;
  if (appearance.textSize === "medium") target.removeAttribute("data-text-size");
  else target.setAttribute("data-text-size", appearance.textSize);
  if (appearance.motion === "system") target.removeAttribute("data-motion");
  else target.setAttribute("data-motion", appearance.motion);
}

const listeners = new Set<() => void>();
let current: Appearance | null = null;

function sameAppearance(a: Appearance, b: Appearance): boolean {
  return a.theme === b.theme && a.textSize === b.textSize && a.motion === b.motion;
}

/** 供 useSyncExternalStore：未变化时返回同一个对象。 */
export function getAppearance(): Appearance {
  if (!current) current = readAppearance();
  return current;
}

function setCurrent(next: Appearance): void {
  if (current && sameAppearance(current, next)) return;
  current = next;
  applyAppearanceToDocument(next);
  for (const listener of [...listeners]) listener();
}

export function updateAppearance(patch: Partial<Appearance>): void {
  const next = parseAppearance({ ...getAppearance(), ...patch });
  // 先开始过渡再换颜色（与 useTimeTheme 同序），否则新颜色已画出，过渡不生效。
  if (next.theme !== getAppearance().theme && typeof document !== "undefined") beginThemeTransition(document.documentElement);
  writeAppearance(next);
  setCurrent(next);
}

function onStorage(event: StorageEvent): void {
  if (event.key !== null && event.key !== APPEARANCE_STORAGE_KEY) return;
  setCurrent(readAppearance());
}

export function subscribeAppearance(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

if (typeof window !== "undefined") {
  // 渲染前先应用一次，避免首屏闪动；其他标签页改动时同步。
  applyAppearanceToDocument(getAppearance());
  window.addEventListener?.("storage", onStorage);
}
