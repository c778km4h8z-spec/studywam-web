import type { Locale } from "../../shared/i18n.ts";

/**
 * 界面语言同步写进账号资料（user_metadata.locale），只为一件事：Supabase 发的注册 / 找回密码邮件
 * 在模板里按它选中文或英文（模板见 docs/SUPABASE_EMAIL_TEMPLATES.md）。语言本身仍存在本机（D2）。
 */
export const ACCOUNT_LOCALE_KEY = "locale";

/** 需要写入时返回要合并进 user_metadata 的内容；已经一致时返回 null。 */
export function accountLocaleUpdate(metadata: unknown, locale: Locale): Record<string, Locale> | null {
  const current = metadata && typeof metadata === "object" ? (metadata as Record<string, unknown>)[ACCOUNT_LOCALE_KEY] : undefined;
  return current === locale ? null : { [ACCOUNT_LOCALE_KEY]: locale };
}
