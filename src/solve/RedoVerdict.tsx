import { Check, X } from "lucide-react";
import { solvePageCopy as t } from "../copy/solvePage.ts";

interface RedoVerdictProps {
  title?: string;
  hint?: string;
  visible?: boolean;
  onChoose: (quality: number) => void;
  busy?: boolean;
  recorded?: boolean;
  error?: string;
  lastQuality?: number | null;
}

export function RedoVerdict({ title = t.redoQuestion, hint = t.verdictHint, visible, onChoose, busy = false, recorded = false, error = "", lastQuality = null }: RedoVerdictProps) {
  if (!visible) return null;
  return (
    <section id="redo-verdict" className="msc-redo-verdict" aria-label={t.redoResult}>
      <p className="msc-redo-verdict-title">{title}</p>
      {recorded ? (
        <>
          <p className="msc-meta" role="status">{t.redoSaved}</p>
          {error && (
            <div className="msc-redo-verdict-retry">
              <p className="msc-error-msg" role="status" aria-live="polite">{error}</p>
              <button
                type="button"
                className="msc-btn msc-btn-primary"
                disabled={busy || lastQuality === null}
                onClick={() => onChoose(lastQuality as number)}
              >
                {busy ? t.retrying : t.retryFinish}
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="msc-redo-verdict-actions">
            <button type="button" className="msc-btn msc-btn-blue" disabled={busy} onClick={() => onChoose(5)}>
              <Check size={14} /> {t.easy}
            </button>
            <button type="button" className="msc-btn msc-btn-ghost" disabled={busy} onClick={() => onChoose(3)}>
              {t.hard}
            </button>
            <button type="button" className="msc-btn msc-btn-red" disabled={busy} onClick={() => onChoose(0)}>
              <X size={14} /> {t.again}
            </button>
          </div>
          <p className="msc-meta">{hint}</p>
          {error && <p className="msc-error-msg" role="status" aria-live="polite">{error}</p>}
        </>
      )}
    </section>
  );
}

