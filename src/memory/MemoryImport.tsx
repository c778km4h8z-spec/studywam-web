import { useState, type FormEvent } from "react";
import { memoryCopy as copy } from "../copy/memory.ts";
import { MEMORY_IMPORT_MAX_CHARS } from "../../shared/learningMemory.ts";
import type { MemoryImportCounts } from "./useLearningMemories.ts";
import "./memory.css";

const length = (value: string) => Array.from(value).length;

/** `/memory?import=1` opens the import panel straight away. */
export const importRequested = (search: string) => new URLSearchParams(search).get("import") === "1";

type Props = {
  /** Without memory access the panel only explains why; nothing is sent. */
  writable: boolean;
  initialOpen?: boolean;
  onImport?: (text: string) => Promise<MemoryImportCounts>;
};

/** "Import from another AI": copy a prompt, paste the answer, the server tidies and saves it. Shows counts only. */
export default function MemoryImport({ writable, initialOpen = false, onImport }: Props) {
  const [open, setOpen] = useState(initialOpen);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<"" | "ok" | "failed">("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<MemoryImportCounts | null>(null);

  const copyPrompt = async () => {
    try { await navigator.clipboard.writeText(copy.import.prompt); setCopied("ok"); }
    catch { setCopied("failed"); }
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!onImport || !text.trim() || busy) return;
    setBusy(true); setError(""); setResult(null);
    try { setResult(await onImport(text)); setText(""); }
    catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  };

  if (!open) {
    return <button type="button" className="msc-btn msc-btn-text msc-memory-import-open" onClick={() => setOpen(true)}>{copy.import.open}</button>;
  }
  const skippedTotal = result ? Object.values(result.skipped).reduce((sum, count) => sum + count, 0) : 0;
  const detail = result ? copy.import.skipDetail(result.skipped) : "";
  return (
    <section className="msc-memory-import" aria-labelledby="memory-import-title">
      <div className="msc-memory-import-head">
        <h2 id="memory-import-title">{copy.import.title}</h2>
        <button type="button" className="msc-btn msc-btn-text" onClick={() => setOpen(false)}>{copy.import.close}</button>
      </div>
      {!writable ? <p className="msc-meta">{copy.import.noAccess}</p> : <>
        <p className="msc-meta">{copy.import.step1}</p>
        <p className="msc-memory-import-prompt" data-testid="memory-import-prompt">{copy.import.prompt}</p>
        <div className="msc-memory-form-actions">
          {copied && <span className="msc-meta" role="status">{copied === "ok" ? copy.import.copied : copy.import.copyFailed}</span>}
          <button type="button" className="msc-btn msc-btn-secondary" onClick={() => void copyPrompt()}>{copy.import.copy}</button>
        </div>
        <form className="msc-memory-form" onSubmit={submit}>
          <label htmlFor="memory-import-text" className="msc-meta">{copy.import.step2}</label>
          <textarea id="memory-import-text" className="msc-textarea" rows={8} value={text} placeholder={copy.import.placeholder}
            aria-label={copy.import.label} disabled={busy} onChange={(event) => setText(event.target.value)} />
          <p className="msc-meta">{copy.import.hint}</p>
          <div className="msc-memory-form-actions">
            <span className="msc-meta">{copy.import.counter(length(text), MEMORY_IMPORT_MAX_CHARS)}</span>
            <button type="submit" className="msc-btn msc-btn-primary" disabled={busy || !text.trim() || length(text) > MEMORY_IMPORT_MAX_CHARS}>
              {busy ? copy.import.submitting : copy.import.submit}
            </button>
          </div>
        </form>
        {error && <p className="msc-memory-error" role="alert">{error}</p>}
        {result && <p className="msc-meta" role="status">{copy.import.result(result.imported, skippedTotal)}{detail ? ` (${detail})` : ""}</p>}
      </>}
    </section>
  );
}
