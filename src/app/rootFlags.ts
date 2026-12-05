import { useEffect, useLayoutEffect } from "react";

/**
 * 写在 <html> 上的状态标记，给 CSS 当属性选择器用。
 *
 * 为什么：`.msc-app:has(.x)`、`body:has(.x)`、`:root:has(.x)` 这类「大祖先看后代」的选择器，会让页面里任何一处 DOM 变化
 * （例如老师流式出字）都使整棵树的样式失效重算（实测占主线程大半时间）。状态本来就在 React 里，由组件在挂载 / 值变化时写到根元素，
 * CSS 改用 `:root[data-xxx] .msc-app …` 即可，不再需要 `:has()`。
 *
 * - `acquireRootFlag`：单值属性，同名标记同时有多个持有者时后来者生效，全部释放后属性被移除。
 * - `acquireRootToken`：空格分隔的标记集合（`[data-root-shell~="msc-app"]`），按引用计数，计数归零才移除该标记。
 * - 没有 `document`（服务端渲染、node 测试）时安全跳过。
 */

const ATTRIBUTE_PREFIX = "data-";

type Holder = { value: string };
const flagHolders = new Map<string, Holder[]>();
const tokenCounts = new Map<string, Map<string, number>>();

function rootElement(): HTMLElement | null {
  return typeof document === "undefined" ? null : document.documentElement ?? null;
}

function writeFlag(name: string): void {
  const element = rootElement();
  if (!element) return;
  const holders = flagHolders.get(name);
  const attribute = ATTRIBUTE_PREFIX + name;
  if (holders && holders.length > 0) element.setAttribute(attribute, holders[holders.length - 1].value);
  else element.removeAttribute(attribute);
}

function writeTokens(name: string): void {
  const element = rootElement();
  if (!element) return;
  const counts = tokenCounts.get(name);
  const attribute = ATTRIBUTE_PREFIX + name;
  if (counts && counts.size > 0) element.setAttribute(attribute, [...counts.keys()].join(" "));
  else element.removeAttribute(attribute);
}

/** 设置 `data-<name>`；返回释放函数（幂等）。 */
export function acquireRootFlag(name: string, value: string): () => void {
  const holder: Holder = { value };
  const holders = flagHolders.get(name) ?? [];
  holders.push(holder);
  flagHolders.set(name, holders);
  writeFlag(name);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const list = flagHolders.get(name);
    if (list) {
      const index = list.indexOf(holder);
      if (index >= 0) list.splice(index, 1);
      if (list.length === 0) flagHolders.delete(name);
    }
    writeFlag(name);
  };
}

/** 往 `data-<name>` 的空格分隔集合里加一个标记；返回释放函数（幂等）。 */
export function acquireRootToken(name: string, token: string): () => void {
  const counts = tokenCounts.get(name) ?? new Map<string, number>();
  counts.set(token, (counts.get(token) ?? 0) + 1);
  tokenCounts.set(name, counts);
  writeTokens(name);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const current = tokenCounts.get(name);
    if (current) {
      const next = (current.get(token) ?? 0) - 1;
      if (next > 0) current.set(token, next);
      else current.delete(token);
      if (current.size === 0) tokenCounts.delete(name);
    }
    writeTokens(name);
  };
}

/** 服务端渲染时 useLayoutEffect 会告警，这里退回 useEffect；浏览器里用 layout effect，避免首帧闪一下。 */
export const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export type RootFlagValue = string | boolean | null | undefined;

function flagText(value: RootFlagValue): string | null {
  if (value === true) return "true";
  if (value === false || value === null || value === undefined) return null;
  return value;
}

/** 组件存在期间把 `data-<name>` 写在 <html> 上；值为 false / null / undefined 时不写。 */
export function useRootFlag(name: string, value: RootFlagValue): void {
  const text = flagText(value);
  useIsomorphicLayoutEffect(() => {
    if (text === null) return undefined;
    return acquireRootFlag(name, text);
  }, [name, text]);
}

export const ROOT_SHELL_ATTRIBUTE = "root-shell";
export const ROOT_THEME_ATTRIBUTE = "root-theme";

export type RootShell =
  | "msc-app"
  | "swam-cover"
  | "chatgpt-entry"
  | "payment-admin"
  | "auth-loading"
  | "brand-loading";

/**
 * 浏览器地址栏 / 系统状态栏的颜色跟当前纸色走。index.html 里写死的是深色，日间模式顶部会是一条黑边。
 * 取根元素上已经生效的 `--paper`（日夜两套都定义在 :root 上），不另存一份色值。
 */
export function syncThemeColorMeta(): void {
  const element = rootElement();
  if (!element || typeof getComputedStyle !== "function") return;
  const paper = getComputedStyle(element).getPropertyValue("--paper").trim();
  if (!paper) return;
  const meta = element.ownerDocument.querySelector('meta[name="theme-color"]');
  if (meta && meta.getAttribute("content") !== paper) meta.setAttribute("content", paper);
}

/** 外壳挂载期间：`data-root-shell` 加上外壳标记，有主题时 `data-root-theme` 同步为外壳当前主题。 */
export function useRootShell(shell: RootShell, theme?: string | null): void {
  useIsomorphicLayoutEffect(() => acquireRootToken(ROOT_SHELL_ATTRIBUTE, shell), [shell]);
  useRootFlag(ROOT_THEME_ATTRIBUTE, theme);
  // 声明在两个标记之后：执行时根元素上的主题属性已经是新的。
  useIsomorphicLayoutEffect(() => { syncThemeColorMeta(); }, [shell, theme]);
}

/** 不渲染任何东西的标记组件，给类组件或需要「出现在某个分支里才生效」的地方用。 */
export function RootFlag({ name, value = true }: { name: string; value?: RootFlagValue }): null {
  useRootFlag(name, value);
  return null;
}

/** 同上，用于外壳。 */
export function RootShellMarker({ shell, theme }: { shell: RootShell; theme?: string | null }): null {
  useRootShell(shell, theme);
  return null;
}
