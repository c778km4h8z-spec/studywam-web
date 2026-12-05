import { LOCALE_NAMES, LOCALES } from "../../shared/i18n.ts";
import { languageCopy as copy } from "../copy/language.ts";
import { getLocale, switchLocale } from "./locale.ts";
import "./languageSwitch.css";

/** 中文 / English 两个选项；当前语言高亮，点另一个就切换并重新加载。 */
export default function LanguageSwitch({ className = "" }: { className?: string }) {
  const current = getLocale();
  return (
    <div className={`paper-language-switch${className ? ` ${className}` : ""}`} role="group" aria-label={copy.label}>
      {LOCALES.map((locale) => (
        <button
          key={locale}
          type="button"
          lang={locale === "en" ? "en" : "zh-CN"}
          className="paper-language-option"
          aria-pressed={locale === current}
          title={copy.hint}
          onClick={() => switchLocale(locale)}
        >
          {LOCALE_NAMES[locale]}
        </button>
      ))}
    </div>
  );
}
