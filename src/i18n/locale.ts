import { DEFAULT_LOCALE, isLocale, LOCALE_HEADER, setDisplayLocale, type Locale } from "../../shared/i18n.ts";

/**
 * 当前界面语言。
 *
 * 语言是本机设置（登录页也要能切换，所以不绑账号）：
 *   1. 用户选过 → 用选过的；
 *   2. 没选过 → 按浏览器语言：中文系统用中文，其他用英文。
 * 语言在页面加载时确定，切换后整页重新加载，所以文案模块可以在加载时一次选好。
 */
export const LOCALE_STORAGE_KEY = "studywam-locale";

export function detectLocale(languages: readonly string[] | undefined): Locale {
  const first = (languages || []).find((value) => typeof value === "string" && value.trim());
  if (!first) return DEFAULT_LOCALE;
  return first.toLowerCase().startsWith("zh") ? "zh" : "en";
}

function readStoredLocale(): Locale | null {
  try {
    const value = window.localStorage?.getItem(LOCALE_STORAGE_KEY);
    return isLocale(value) ? value : null;
  } catch {
    return null;
  }
}

function browserLanguages(): readonly string[] | undefined {
  const nav = window.navigator;
  if (!nav) return undefined;
  return nav.languages?.length ? nav.languages : nav.language ? [nav.language] : undefined;
}

function resolveLocale(): Locale {
  // 没有浏览器环境（单元测试、服务端预渲染）时保持中文，现有行为不变。
  if (typeof window === "undefined") return DEFAULT_LOCALE;
  return readStoredLocale() ?? detectLocale(browserLanguages());
}

const current: Locale = resolveLocale();
// shared/ 里产出界面文字的纯函数按这个语言取文案。
setDisplayLocale(current);

export function getLocale(): Locale {
  return current;
}

/** 给 Intl 用的完整语言标签。 */
export function intlLocale(locale: Locale = current): string {
  return locale === "en" ? "en-US" : "zh-CN";
}

/** `<html lang>` 与当前语言保持一致，读屏软件和浏览器翻译提示依赖它。 */
export function applyDocumentLocale(locale: Locale = current) {
  if (typeof document === "undefined") return;
  document.documentElement.lang = locale === "en" ? "en" : "zh-CN";
}

/** 记住选择并整页重新加载；本地数据与草稿都已持久化，不会丢失。 */
export function switchLocale(next: Locale) {
  if (next === current) return;
  try {
    window.localStorage?.setItem(LOCALE_STORAGE_KEY, next);
  } catch {
    // 存不下时仍切换本次页面；下次打开会回到按浏览器语言判断。
  }
  window.location.reload();
}

/**
 * 发往本站接口的请求带上界面语言（服务端据此返回对应语言的提示）。
 * 跨域地址（云端图片的签名链接等）不加，避免多出一次预检请求。
 */
export function localeRequestHeaders(input: RequestInfo | URL): Record<string, string> {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  try {
    const base = typeof location === "undefined" ? "http://localhost/" : location.href;
    const target = new URL(raw, base);
    if (typeof location !== "undefined" && target.origin !== location.origin) return {};
    if (typeof location === "undefined" && /^[a-z][a-z0-9+.-]*:/i.test(raw)) return {};
  } catch {
    return {};
  }
  return { [LOCALE_HEADER]: current };
}
