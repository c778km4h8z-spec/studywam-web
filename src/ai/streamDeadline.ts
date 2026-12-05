export const STUDY_STREAM_IDLE_MS = 60_000;
export const STUDY_TEXT_STREAM_TOTAL_MS = 11 * 60_000;
export const STUDY_IMAGE_STREAM_TOTAL_MS = 13 * 60_000;

/** Heartbeats count as activity, so healthy deep thinking keeps its full budget. */
export function streamDeadline(parent: AbortSignal | undefined, totalMs: number, timeoutError: () => Error) {
  const controller = new AbortController();
  let idle: ReturnType<typeof setTimeout> | undefined;
  let total: ReturnType<typeof setTimeout> | undefined;
  const abort = () => controller.abort(parent?.reason);
  const timeout = () => { if (!controller.signal.aborted) controller.abort(timeoutError()); };
  const touch = () => {
    if (idle !== undefined) clearTimeout(idle);
    if (!controller.signal.aborted) idle = setTimeout(timeout, STUDY_STREAM_IDLE_MS);
  };
  if (parent?.aborted) abort();
  else {
    parent?.addEventListener("abort", abort, { once: true });
    total = setTimeout(timeout, totalMs);
    touch();
  }
  return { signal: controller.signal, touch, cleanup: () => {
    if (idle !== undefined) clearTimeout(idle);
    if (total !== undefined) clearTimeout(total);
    parent?.removeEventListener("abort", abort);
  } };
}
