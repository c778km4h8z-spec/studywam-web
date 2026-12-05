import { RotateCcw, Square } from "lucide-react";
import type { MathTextComponent } from "../ui/WorkingLineTranscript.tsx";
import { explainStreamCopy } from "../copy/explainStream.ts";
import "./streamingFeedback.css";

export default function ExplainCheckPreview({ preview, busy, retryable = true, error, chunkProgress, onRetry, onStop, MathText }: {
  preview: { text: string; incomplete: boolean }; busy: boolean; error?: string;
  retryable?: boolean;
  chunkProgress?: { index: number; total: number } | null;
  onRetry: () => unknown; onStop: () => void; MathText: MathTextComponent;
}) {
  return <>
    <div className="msc-feedback-scroll msc-explain-stream-scroll">
      <section className="msc-feedback-block verdict" aria-busy={busy}>
        <header className="msc-feedback-block-head">
          <span>{explainStreamCopy.title}</span>
          <span role="status">{preview.incomplete ? explainStreamCopy.incomplete : explainStreamCopy.streaming}</span>
        </header>
        <div className="msc-feedback-block-body">
          {preview.text ? <div className="msc-explain-stream-text"><MathText text={preview.text} /></div>
            : <p className="msc-meta">{chunkProgress ? explainStreamCopy.chunk(chunkProgress.index + 1, chunkProgress.total) : explainStreamCopy.reading}</p>}
        </div>
      </section>
      {error && <p className="msc-error-msg" role="status">{error}</p>}
    </div>
    {(busy || retryable) && <div className="msc-session-footer">
      <button type="button" className="msc-btn msc-btn-primary msc-session-primary" onClick={busy ? onStop : onRetry}>
        {busy ? <Square size={14} /> : <RotateCcw size={14} />}
        {busy ? explainStreamCopy.stop : explainStreamCopy.retry}
      </button>
    </div>}
  </>;
}
