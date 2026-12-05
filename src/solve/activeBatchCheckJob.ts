/**
 * 「查找错题」任务的 durable 指针。
 *
 * 一次批量检查提交之后，真正的事实来源在服务端；本模块只在这个浏览器、这个账号
 * 的 localStorage 里留一个"我提交过 jobId=… 这个任务"的指针，好让刷新或离开页面
 * 之后还能找回同一个任务，而不是重新提交一次。
 *
 * Phase 7 把它从 App.jsx 原样搬到 solve feature 下面：**storage key 前缀、过期
 * 时长、字段和校验规则一个字都没有改**。
 *
 * 指针按账号分区（key 里带 userId），所以换账号读不到上一个账号的任务。
 */

export const BATCH_CHECK_POLL_TIMEOUT_MS = 15 * 60 * 1_000 + 30_000;
const BATCH_CHECK_ACTIVE_JOB_MAX_AGE_MS = 30 * 60 * 1_000;
const BATCH_CHECK_ACTIVE_JOB_STORAGE_PREFIX = "studywam-active-batch-check:";

export type ActiveBatchCheckJob = {
  jobId: string;
  subject: string | null;
  createdAt: number;
};

function activeBatchCheckStorageKey(userId?: string | null): string {
  return userId ? `${BATCH_CHECK_ACTIVE_JOB_STORAGE_PREFIX}${userId}` : "";
}

export function readActiveBatchCheckJob(userId?: string | null): ActiveBatchCheckJob | null {
  const key = activeBatchCheckStorageKey(userId);
  if (!key || typeof window === "undefined") return null;
  try {
    const parsed = JSON.parse(window.localStorage.getItem(key) || "null");
    if (!parsed || typeof parsed.jobId !== "string") return null;
    const createdAt = Number(parsed.createdAt);
    if (!Number.isFinite(createdAt) || Date.now() - createdAt > BATCH_CHECK_ACTIVE_JOB_MAX_AGE_MS) {
      window.localStorage.removeItem(key);
      return null;
    }
    return {
      jobId: parsed.jobId,
      subject: typeof parsed.subject === "string" ? parsed.subject : null,
      createdAt,
    };
  } catch {
    return null;
  }
}

export function writeActiveBatchCheckJob(userId: string | null | undefined, job: ActiveBatchCheckJob): void {
  const key = activeBatchCheckStorageKey(userId);
  if (!key || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(job));
  } catch {
    // localStorage 不可用时不影响当前请求；刷新后用户可以重新发起检查。
  }
}

export function clearActiveBatchCheckJob(userId?: string | null, expectedJobId?: string): void {
  const key = activeBatchCheckStorageKey(userId);
  if (!key || typeof window === "undefined") return;
  try {
    if (!expectedJobId) {
      window.localStorage.removeItem(key);
      return;
    }
    const current = JSON.parse(window.localStorage.getItem(key) || "null");
    if (!current || current.jobId === expectedJobId) window.localStorage.removeItem(key);
  } catch {
    // 清理失败不会影响服务端任务状态；下次读取会再次尝试校验和清理。
  }
}
