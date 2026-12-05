import { useEffect, useId, useState } from "react";
import { memoryCopy as copy } from "../copy/memory.ts";
import { effectiveMemorySettings, type MemorySettings } from "../../shared/memorySettings.ts";

export type MemorySettingsTogglesProps = {
  /** 账号里存的原始值（parseMemorySettings 的结果）；「记下新内容」的原值在「参考记忆」关闭时也要保留。 */
  value: MemorySettings;
  /** 保存整份设置；失败时抛错，开关随即恢复原值。 */
  onSave: (next: MemorySettings) => Promise<void>;
};

/** 记忆页的两个开关。账号级设置，保存在 user_metadata.memory_settings（docs/MEMORY_PAGE_REDESIGN_PLAN.md §4）。 */
export default function MemorySettingsToggles({ value, onSave }: MemorySettingsTogglesProps) {
  const id = useId();
  const [saved, setSaved] = useState<MemorySettings | null>(null);
  const [pending, setPending] = useState<MemorySettings | null>(null);
  const [error, setError] = useState(false);
  // 账号数据刷新（例如在别处改过）后，以账号里的值为准。
  useEffect(() => { setSaved(null); }, [value.reference, value.generate]);

  const raw = pending || saved || value;
  const shown = effectiveMemorySettings(raw);
  const saving = pending !== null;

  const change = async (next: MemorySettings) => {
    if (saving) return;
    setError(false);
    setPending(next);
    try {
      await onSave(next);
      setSaved(next);
    } catch {
      setError(true);
    } finally {
      setPending(null);
    }
  };

  const referenceHintId = `${id}-reference-hint`, generateHintId = `${id}-generate-hint`, needsId = `${id}-generate-needs`;
  return (
    <section className="msc-memory-settings" aria-label={copy.settingsLabel}>
      <div className="msc-memory-setting">
        <div className="msc-memory-setting-text">
          <label htmlFor={`${id}-reference`} className="msc-memory-setting-title">{copy.settingReference}</label>
          <p id={referenceHintId} className="msc-memory-setting-hint">{copy.settingReferenceHint}</p>
        </div>
        <span className="msc-memory-switch">
          <input id={`${id}-reference`} type="checkbox" role="switch" checked={shown.reference} disabled={saving}
            aria-describedby={referenceHintId}
            onChange={(event) => { void change({ ...raw, reference: event.target.checked }); }} />
          <span className="msc-memory-switch-track" aria-hidden="true" />
        </span>
      </div>
      <div className="msc-memory-setting">
        <div className="msc-memory-setting-text">
          <label htmlFor={`${id}-generate`} className="msc-memory-setting-title">{copy.settingGenerate}</label>
          <p id={generateHintId} className="msc-memory-setting-hint">{copy.settingGenerateHint}</p>
          {!shown.reference && <p id={needsId} className="msc-memory-setting-hint">{copy.settingGenerateNeedsReference}</p>}
        </div>
        <span className="msc-memory-switch">
          <input id={`${id}-generate`} type="checkbox" role="switch" checked={shown.generate} disabled={saving || !shown.reference}
            aria-describedby={shown.reference ? generateHintId : `${generateHintId} ${needsId}`}
            onChange={(event) => { void change({ ...raw, generate: event.target.checked }); }} />
          <span className="msc-memory-switch-track" aria-hidden="true" />
        </span>
      </div>
      {error && <p role="status" aria-live="polite" className="msc-error-msg">{copy.settingSaveFailed}</p>}
    </section>
  );
}
