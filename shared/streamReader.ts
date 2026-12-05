/** A transport's read/cancel promises may outlive its AbortSignal. */
export async function readStreamChunk<T>(reader: ReadableStreamDefaultReader<T>, signal?: AbortSignal): Promise<ReadableStreamReadResult<T>> {
  if (signal?.aborted) throw signal.reason || new DOMException("Aborted", "AbortError");
  if (!signal) return reader.read();
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener("abort", abort); reject(signal.reason || new DOMException("Aborted", "AbortError")); };
    signal.addEventListener("abort", abort, { once: true });
    reader.read().then(result => { signal.removeEventListener("abort", abort); resolve(result); }, error => { signal.removeEventListener("abort", abort); reject(error); });
    if (signal.aborted) abort();
  });
}

/** Cleanup is best effort; a stuck cancel must not hold the UI or settlement. */
export function releaseStreamReader(reader: ReadableStreamDefaultReader<unknown>, cancel = false): void {
  if (cancel) { try { void reader.cancel().catch(() => {}); } catch { /* already closed */ } }
  try { reader.releaseLock(); } catch { /* a broken transport may keep a pending read */ }
}
