import { paperExplainCopy as copy } from "../copy/paperExplain.ts";
import { Loader2, RotateCcw } from "lucide-react";
import "./contextualExplain.css";
import "./paperExplain.css";

export function ExplainError({
  error,
  refunded,
  retryable,
  busy,
  onRetry,
}: {
  error?: string;
  refunded?: boolean;
  retryable?: boolean;
  busy?: boolean;
  onRetry: () => void | Promise<void>;
}) {
  if (!error) return null;
  return (
    <div className="msc-ai-error">
      <p className="msc-error-msg">{error}</p>
      {refunded && <p className="msc-meta">{copy.failureNotCharged}</p>}
      {retryable && (
        <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" disabled={busy} onClick={onRetry}>
          {busy ? <Loader2 size={14} className="msc-spin" /> : <RotateCcw size={14} />}
          {copy.regenerate}
        </button>
      )}
    </div>
  );
}
