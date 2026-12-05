import { reviewChatCopy as copy } from "../copy/reviewChat.ts";
import "./reviewChat.css";

/** The one small line while a review runs in the conversation (F19 R2): "Review 2/5 · Stop for now".
 * `inline` puts it inside the teacher's title row (between the name and the "…" menu) instead of a row of its own;
 * an error and its retry wrap to a second line only while there is one.
 * `part` splits it for the phone top bar (S5): "progress" is only the small line under the teacher's name (the "Stop for now" tap target is at least
 * 44px tall), "error" is only the error and its retry, which sit at the top of the conversation; the default shows both, as before. */
export default function ReviewChatBar({ position, total, busy = false, error = "", inline = false, part = "all", onRetry, onStop }: { position: number; total: number; busy?: boolean; error?: string; inline?: boolean; part?: "all" | "progress" | "error"; onRetry?: () => void; onStop?: () => void }) {
  const showProgress = part !== "error";
  const showError = part !== "progress" && Boolean(error);
  return (
    <div className={`msc-review-chat-bar${inline ? " is-inline" : ""}${part === "progress" ? " is-slot" : ""}${part === "error" ? " is-top-error" : ""}${showError ? " has-error" : ""}`} role="status" aria-label={copy.barLabel}>
      {showProgress && total > 0 && <span>{copy.bar(position, total)}</span>}
      {showProgress && onStop && <span aria-hidden="true">·</span>}
      {showProgress && onStop && <button type="button" className="msc-btn msc-btn-text msc-btn-sm" disabled={busy} onClick={onStop}>{copy.stop}</button>}
      {showError && <p className="msc-review-chat-error" role="status" aria-live="polite"><span className="msc-error-msg">{error}</span>{onRetry && <button type="button" className="msc-btn msc-btn-text msc-btn-sm" disabled={busy} onClick={onRetry}>{copy.retry}</button>}</p>}
    </div>
  );
}
