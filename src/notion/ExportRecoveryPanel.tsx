import { useEffect, useRef, useState } from 'react';
import { notionRecoveryCopy as copy } from '../copy/notionRecovery.ts';
import { assertNotionRequestCurrent, recoverNotionExport, type NotionRequestOptions } from './notionApi.ts';

export default function ExportRecoveryPanel({ getOptions, onRecovered }: {
  getOptions: () => NotionRequestOptions; onRecovered: () => Promise<void>;
}) {
  const [page, setPage] = useState(''), [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => { const controller = new AbortController(); lifetime.current = controller; return () => controller.abort(); }, []);
  const recover = async (confirmMissing: boolean) => {
    if (busy || !lifetime.current || lifetime.current.signal.aborted) return;
    const initial = getOptions(), signal = AbortSignal.any([lifetime.current.signal, ...(initial.signal ? [initial.signal] : [])]);
    const options = { ...initial, signal };
    setBusy(true); setError('');
    try {
      await recoverNotionExport(confirmMissing ? { confirmMissing: true } : { pageId: page.trim() }, options);
      assertNotionRequestCurrent(options);
      await onRecovered();
    } catch (cause) {
      if (!signal.aborted && options.isCurrent()) setError(cause instanceof Error ? cause.message : copy.failed);
    } finally { if (!signal.aborted && options.isCurrent()) setBusy(false); }
  };
  return <section className="notion-recovery">
    <h3>{copy.title}</h3><p className="notion-meta">{copy.description}</p>
    <label>{copy.page}<input className="msc-input" value={page} disabled={busy} onChange={event => setPage(event.target.value)} /></label>
    <button type="button" className="msc-btn msc-btn-secondary" disabled={busy || !page.trim()} onClick={() => void recover(false)}>{busy ? copy.busy : copy.usePage}</button>
    <label><input type="checkbox" checked={missing} disabled={busy} onChange={event => setMissing(event.target.checked)} />{copy.missing}</label>
    <button type="button" className="msc-btn msc-btn-text" disabled={busy || !missing} onClick={() => void recover(true)}>{copy.reset}</button>
    {error && <p role="alert" className="notion-error">{error}</p>}
  </section>;
}
