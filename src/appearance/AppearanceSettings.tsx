import { useSyncExternalStore } from "react";
import { appearanceCopy as copy } from "../copy/appearance.ts";
import {
  getAppearance,
  subscribeAppearance,
  updateAppearance,
  type Appearance,
} from "./appearance.ts";
import "../i18n/languageSwitch.css";
import "./appearance.css";

type Option = { value: string; label: string };

function Row<K extends keyof Appearance>({ field, title, hint, options, current }: {
  field: K;
  title: string;
  hint: string;
  options: readonly Option[];
  current: Appearance[K];
}) {
  return (
    <div className="my-link-row my-settings-static msc-appearance-row">
      <span className="my-link-copy">
        <strong>{title}</strong>
        <small className="msc-appearance-hint">{hint}</small>
      </span>
      <div className="paper-language-switch msc-appearance-options" role="group" aria-label={title}>
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            className="paper-language-option"
            aria-pressed={option.value === current}
            onClick={() => updateAppearance({ [field]: option.value } as Partial<Appearance>)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** 设置页「外观」三行：主题、正文字号、动效。选项立即生效，不刷新页面。 */
export default function AppearanceSettings() {
  const appearance = useSyncExternalStore(subscribeAppearance, getAppearance, getAppearance);
  return (
    <>
      <Row field="theme" title={copy.theme} hint={copy.themeHint} current={appearance.theme} options={[
        { value: "auto", label: copy.themeAuto },
        { value: "day", label: copy.themeDay },
        { value: "night", label: copy.themeNight },
      ]} />
      <Row field="textSize" title={copy.textSize} hint={copy.textSizeHint} current={appearance.textSize} options={[
        { value: "small", label: copy.small },
        { value: "medium", label: copy.medium },
        { value: "large", label: copy.large },
      ]} />
      <Row field="motion" title={copy.motion} hint={copy.motionHint} current={appearance.motion} options={[
        { value: "system", label: copy.motionSystem },
        { value: "reduce", label: copy.motionReduce },
      ]} />
    </>
  );
}
