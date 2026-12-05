import { replyRecoveryCopy } from "../copy/replyRecovery.ts";

export type ReplyStopOutcome = "pending" | "queued" | "started";
/** Resolve after a checkpoint await too: a fast cancellation receipt must not
 * be overwritten by a slower partial-history save. */
export function replyStopMessage(outcome?: ReplyStopOutcome): string {
  return outcome === "started" ? replyRecoveryCopy.stoppedAfterStart
    : outcome === "queued" ? replyRecoveryCopy.stopped : replyRecoveryCopy.stoppedPending;
}
