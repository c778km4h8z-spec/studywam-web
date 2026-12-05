/**
 * 界面语言的共用部分（前端与服务端都可引用，纯逻辑）。
 *
 * 每个文案模块同时写中文与英文两份：
 *   const zh = { … } as const;
 *   const en: CopyShape<typeof zh> = { … };
 * CopyShape 要求英文与中文的键、层级、函数参数完全一致，漏写、多写都过不了类型检查。
 * 计划见 docs/ENGLISH_I18N_PLAN.md。
 */

export const LOCALES = ["zh", "en"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "zh";

/** 语言名永远用它自己的语言写，看不懂当前界面的人也能找到；不随界面翻译。 */
export const LOCALE_NAMES: Readonly<Record<Locale, string>> = { zh: "中文", en: "English" };

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

/** 中文版的「形状」：字面量放宽为 string，函数保留参数、返回字符串。 */
export type CopyShape<T> =
  T extends string ? string
    : T extends (...args: infer A) => infer R ? (...args: A) => CopyShape<R>
      : T extends readonly (infer U)[] ? readonly CopyShape<U>[]
        : T extends object ? { readonly [K in keyof T]: CopyShape<T[K]> }
          : T;

export type CopyPair<T> = { readonly zh: T; readonly en: CopyShape<T> };

/** 所有文案模块在加载时登记到这里，供测试检查英文是否完整。 */
const registry = new Map<string, CopyPair<unknown>>();

export function defineCopy<T>(name: string, pair: CopyPair<T>): CopyPair<T> {
  registry.set(name, pair as CopyPair<unknown>);
  return pair;
}

export function registeredCopies(): ReadonlyMap<string, CopyPair<unknown>> {
  return registry;
}

/** 按语言取一份文案。返回放宽后的形状（字面量 → string），调用处不会依赖某一种语言的具体字面量。 */
export function copyFor<T>(pair: CopyPair<T>, locale: Locale): CopyShape<T> {
  return (locale === "en" ? pair.en : pair.zh) as CopyShape<T>;
}

export const CJK_PATTERN = /[㐀-鿿豈-﫿　-〿！-～]/;

export function containsCjk(value: string): boolean {
  return CJK_PATTERN.test(value);
}

/** 前端每个请求都带上当前界面语言；服务端据此决定返回给用户看的提示用哪种语言。 */
export const LOCALE_HEADER = "X-StudyWAM-Locale";

/** 只认明确的 `en`；缺失或其它值一律中文，旧客户端的行为不变。 */
export function localeFromHeader(value: string | null | undefined): Locale {
  return typeof value === "string" && value.trim().toLowerCase() === "en" ? "en" : DEFAULT_LOCALE;
}

/*
 * 服务端提示的中英对照。
 *
 * 服务端代码照旧产出中文（日志、测试、旧客户端都依赖它），响应离开 Worker 前再按请求语言换成英文：
 *   - 静态句子在 serverCopy() 登记时整句入表；
 *   - 带变量的句子在生成时把「这一句中文 → 这一句英文」记下（有上限，旧的先淘汰）。
 * 只替换整句完全相同的文字，用户自己写的内容不会被碰到。
 */
const staticServerText = new Map<string, string>();
const renderedServerText = new Map<string, string>();
const RENDERED_SERVER_TEXT_LIMIT = 2_000;

function indexServerText(zh: unknown, en: unknown) {
  if (typeof zh === "string" && typeof en === "string") {
    if (zh !== en) staticServerText.set(zh, en);
  } else if (Array.isArray(zh) && Array.isArray(en)) {
    zh.forEach((item, index) => indexServerText(item, en[index]));
  } else if (zh && en && typeof zh === "object" && typeof en === "object") {
    for (const key of Object.keys(zh)) indexServerText((zh as Record<string, unknown>)[key], (en as Record<string, unknown>)[key]);
  }
}

function rememberRenderedServerText(zh: string, en: string) {
  if (zh === en || staticServerText.has(zh)) return;
  renderedServerText.delete(zh);
  renderedServerText.set(zh, en);
  if (renderedServerText.size > RENDERED_SERVER_TEXT_LIMIT) {
    renderedServerText.delete(renderedServerText.keys().next().value as string);
  }
}

function wrapServerCopy(zh: unknown, en: unknown): unknown {
  if (typeof zh === "function" && typeof en === "function") {
    return (...args: unknown[]) => {
      const zhText = zh(...args);
      const enText = en(...args);
      if (typeof zhText === "string" && typeof enText === "string") rememberRenderedServerText(zhText, enText);
      return zhText;
    };
  }
  if (Array.isArray(zh)) return zh;
  if (zh && en && typeof zh === "object" && typeof en === "object") {
    return Object.fromEntries(Object.keys(zh).map((key) => [
      key,
      wrapServerCopy((zh as Record<string, unknown>)[key], (en as Record<string, unknown>)[key]),
    ]));
  }
  return zh;
}

/**
 * 服务端文案：取值与中文版相同，同时把每一句登记进中英对照。
 * 用法：`export const xServerCopy = serverCopy(defineCopy("server:x", { zh, en }));`
 */
export function serverCopy<T>(pair: CopyPair<T>): CopyShape<T> {
  indexServerText(pair.zh, pair.en);
  return wrapServerCopy(pair.zh, pair.en) as CopyShape<T>;
}

/** 按语言取一句服务端提示；不在对照表里的文字（用户内容、日志、未登记的句子）原样返回。 */
export function translateServerText(text: string, locale: Locale): string {
  if (locale !== "en") return text;
  return staticServerText.get(text) ?? renderedServerText.get(text) ?? text;
}

/** 从请求头对象（Headers 或 Object.fromEntries 后的小写键对象）读出界面语言。 */
export function localeFromHeaders(headers: Headers | Record<string, string | undefined> | null | undefined): Locale {
  if (!headers) return DEFAULT_LOCALE;
  if (typeof (headers as Headers).get === "function") return localeFromHeader((headers as Headers).get(LOCALE_HEADER));
  const record = headers as Record<string, string | undefined>;
  return localeFromHeader(record[LOCALE_HEADER.toLowerCase()] ?? record[LOCALE_HEADER]);
}

/**
 * 界面上显示的语言（前端在 src/i18n/locale.ts 加载时设置；服务端不设置，保持中文）。
 * 给 shared/ 里少数需要直接产出界面文字的纯函数用（例如批量找错题结果、「看起来做对了」的固定回复）。
 */
let currentDisplayLocale: Locale = DEFAULT_LOCALE;
export function setDisplayLocale(locale: Locale) {
  currentDisplayLocale = locale;
}
export function displayLocale(): Locale {
  return currentDisplayLocale;
}
