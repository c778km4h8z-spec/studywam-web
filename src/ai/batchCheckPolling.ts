export type BatchCheckPollWaitResult = "ready" | "cancelled" | "deadline";

type PollError = {
  reason?: string;
  status?: number;
  retryable?: boolean;
};

type PollStatus = {
  status: string;
};

const DEFAULT_NETWORK_RETRY_DELAY_MS = 1_500;
const MAX_NETWORK_RETRY_DELAY_MS = 10_000;

export function nextBatchCheckPollDelayMs(pollCount: number): number {
  if (pollCount <= 2) return 1_500;
  if (pollCount <= 5) return 3_000;
  if (pollCount <= 8) return 8_000;
  return 10_000;
}

export function nextBatchCheckNetworkRetryDelayMs(
  failureCount: number,
  random = Math.random
): number {
  const exponential = Math.min(
    MAX_NETWORK_RETRY_DELAY_MS,
    DEFAULT_NETWORK_RETRY_DELAY_MS * 2 ** Math.max(0, failureCount - 1)
  );
  const jitter = Math.floor(Math.max(0, Math.min(1, random())) * 250);
  return Math.min(MAX_NETWORK_RETRY_DELAY_MS, exponential + jitter);
}

function isDocumentVisible(documentRef: Document | undefined): boolean {
  return !documentRef || documentRef.visibilityState === "visible";
}

export function waitForBatchCheckPoll(
  delayMs: number,
  {
    deadlineAt,
    isCancelled = () => false,
    signal,
    documentRef = typeof document === "undefined" ? undefined : document,
  }: {
    deadlineAt: number;
    isCancelled?: () => boolean;
    signal?: AbortSignal;
    documentRef?: Document;
  }
): Promise<BatchCheckPollWaitResult> {
  const cancelled = () => isCancelled() || signal?.aborted === true;
  if (cancelled()) return Promise.resolve("cancelled");
  if (Date.now() >= deadlineAt) return Promise.resolve("deadline");

  return new Promise((resolve) => {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    let intervalId: ReturnType<typeof setInterval> | undefined;
    let settled = false;

    const finish = (result: BatchCheckPollWaitResult) => {
      if (settled) return;
      settled = true;
      if (timeoutId !== undefined) clearTimeout(timeoutId);
      if (intervalId !== undefined) clearInterval(intervalId);
      documentRef?.removeEventListener("visibilitychange", onVisibilityChange);
      signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };

    const check = () => {
      if (cancelled()) {
        finish("cancelled");
        return;
      }
      if (Date.now() >= deadlineAt) {
        finish("deadline");
        return;
      }
      if (!isDocumentVisible(documentRef)) return;
      if (Date.now() >= readyAt || wasHidden) finish("ready");
    };

    const onVisibilityChange = () => check();
    const onAbort = () => finish("cancelled");
    const waitUntil = Math.min(Math.max(0, delayMs), Math.max(0, deadlineAt - Date.now()));
    const readyAt = Date.now() + waitUntil;
    let wasHidden = !isDocumentVisible(documentRef);

    documentRef?.addEventListener("visibilitychange", onVisibilityChange);
    signal?.addEventListener("abort", onAbort, { once: true });

    // 页面隐藏期间不发状态请求；低频检查只负责响应取消和总截止时间，
    // 真正恢复前台由 visibilitychange 立即唤醒。页面在等待期间隐藏后，
    // 回到前台会立即放行下一次状态请求，不再额外等待原来的 delay。
    intervalId = setInterval(() => {
      if (!isDocumentVisible(documentRef)) wasHidden = true;
      check();
    }, 500);
    timeoutId = setTimeout(check, waitUntil);
    check();
  });
}

function isRetryablePollError(error: unknown): boolean {
  const candidate = error as PollError | null;
  return candidate?.reason === "network_error"
    || candidate?.reason === "usage_service_error"
    || candidate?.retryable === true
    || Number(candidate?.status) >= 500;
}

export async function pollBatchCheckJob<T extends PollStatus>({
  getStatus,
  deadlineAt,
  isCancelled = () => false,
  signal,
  onStatus,
  onRecovered,
}: {
  getStatus: () => Promise<T>;
  deadlineAt: number;
  isCancelled?: () => boolean;
  signal?: AbortSignal;
  onStatus?: (status: T) => void;
  onRecovered?: () => void;
}): Promise<{ status?: T; cancelled: boolean; timedOut: boolean }> {
  let pollCount = 0;
  let networkFailureCount = 0;

  while (Date.now() <= deadlineAt) {
    if (isCancelled() || signal?.aborted) return { cancelled: true, timedOut: false };

    const visible = await waitForBatchCheckPoll(0, {
      deadlineAt,
      isCancelled,
      signal,
    });
    if (visible === "cancelled") return { cancelled: true, timedOut: false };
    if (visible === "deadline") return { cancelled: false, timedOut: true };

    let status: T;
    try {
      status = await getStatus();
      if (networkFailureCount > 0) onRecovered?.();
      networkFailureCount = 0;
    } catch (error) {
      if (isCancelled() || signal?.aborted) return { cancelled: true, timedOut: false };
      if (!isRetryablePollError(error)) throw error;
      networkFailureCount += 1;
      const waitResult = await waitForBatchCheckPoll(
        nextBatchCheckNetworkRetryDelayMs(networkFailureCount),
        { deadlineAt, isCancelled, signal }
      );
      if (waitResult === "cancelled") return { cancelled: true, timedOut: false };
      if (waitResult === "deadline") return { cancelled: false, timedOut: true };
      continue;
    }

    if (isCancelled() || signal?.aborted) return { cancelled: true, timedOut: false };
    onStatus?.(status);
    if (["succeeded", "failed", "needs_reconcile"].includes(status.status)) {
      return { status, cancelled: false, timedOut: false };
    }

    pollCount += 1;
    const waitResult = await waitForBatchCheckPoll(nextBatchCheckPollDelayMs(pollCount), {
      deadlineAt,
      isCancelled,
      signal,
    });
    if (waitResult === "cancelled") return { cancelled: true, timedOut: false };
    if (waitResult === "deadline") return { cancelled: false, timedOut: true };
  }

  return { cancelled: false, timedOut: true };
}
