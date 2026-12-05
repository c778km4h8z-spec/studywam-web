import type { ReviewStorageStatus } from "./useReviewCheckpoint.ts";
import { reviewCopy } from "../copy/review.ts";
export default function ReviewStorageNotice({ status }: { status?: ReviewStorageStatus }) {
  if (!status?.message) return null;
  return <div className={status.error ? "msc-review-storage msc-error-msg" : "msc-review-storage msc-meta"} role={status.error ? "alert" : "status"}>
    {status.message}
    {status.error && <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={status.retry}>{reviewCopy.retryStorage}</button>}
  </div>;
}
