import { useId, useMemo, useState, type ReactNode } from "react";
import { messageFoldPreview, MESSAGE_FOLD_AT, type MessageFoldLimit } from "../../shared/messageFold.ts";
import { messageFoldCopy as copy } from "../copy/messageFold.ts";
import { intlLocale } from "../i18n/locale.ts";
import "./messageFold.css";

/** Presentation only: callers continue to own the full source, attachments and quote metadata. */
export default function FoldableMessage({ text, live = false, limit = MESSAGE_FOLD_AT, renderText, renderFull }: {
  text: string;
  live?: boolean;
  limit?: MessageFoldLimit;
  renderText: (text: string) => ReactNode;
  /** Preserve annotated / structured rendering when expanded. */
  renderFull?: () => ReactNode;
}) {
  const [expandedText, setExpandedText] = useState<string | null>(null);
  const contentId = `message-fold-${useId().replace(/:/g, "")}`;
  const preview = useMemo(() => live ? null : messageFoldPreview(text, limit), [text, live, limit]);
  const expanded = expandedText === text;
  const folded = preview !== null && !expanded;
  return <div className="msc-message-fold" data-message-folded={folded ? "true" : undefined}>
    <div id={contentId} className="msc-message-fold-body">
      {folded ? renderText(preview) : renderFull ? renderFull() : renderText(text)}
    </div>
    {preview !== null && <button type="button" className="msc-btn msc-btn-text msc-message-fold-toggle"
      aria-expanded={expanded} aria-controls={contentId} data-reply-quote-ui="true"
      onClick={() => setExpandedText(expanded ? null : text)}>
      {expanded ? copy.showLess : copy.showAll(new Intl.NumberFormat(intlLocale()).format(text.length))}
    </button>}
  </div>;
}
