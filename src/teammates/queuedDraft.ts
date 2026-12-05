import type { TeammateQuote } from "../../shared/teammates.ts";
import { TEAMMATE_LIMITS } from "../../shared/teammates.ts";
import type { CompressedStudyImage } from "../images/imageCompression.ts";
import { hasUnreadyDraftImages } from "../images/studyImagePreupload.ts";

export type TeammateDraft = { text: string; images: CompressedStudyImage[]; quote?: TeammateQuote | null };
export type DraftIssue = "images" | "text" | "unready" | "quote";
/** Copy containers, keeping prepared image identities (including their upload state). */
export function snapshotDraft(draft: TeammateDraft): TeammateDraft {
  return { text: draft.text.trim(), images: [...draft.images], quote: draft.quote ? { ...draft.quote } : undefined };
}
export function draftIssue(draft: TeammateDraft, maxImages: number): DraftIssue | null {
  if (hasUnreadyDraftImages(draft.images)) return "unready";
  if (draft.images.length > maxImages) return "images";
  if (draft.text.trim().length > TEAMMATE_LIMITS.question) return "text";
  return null;
}
/** Restoration has no send limit: the learner can remove excess content explicitly. */
export function restoreQueuedDraft(queued: TeammateDraft, later: TeammateDraft): TeammateDraft {
  return { text: [queued.text, later.text].filter(text => text.trim()).join("\n"), images: [...queued.images, ...later.images], quote: later.quote || queued.quote };
}
export function appendQueuedDraft(queued: TeammateDraft | null, draft: TeammateDraft, maxImages: number):
  { payload: TeammateDraft; issue: DraftIssue | null } {
  const payload = queued ? restoreQueuedDraft(queued, snapshotDraft(draft)) : snapshotDraft(draft);
  const conflictingQuote = queued?.quote && draft.quote && (queued.quote.messageId !== draft.quote.messageId || queued.quote.text !== draft.quote.text);
  return { payload, issue: conflictingQuote ? "quote" : draftIssue(payload, maxImages) };
}

/** Keep the queue visible and retractable until dispatch; take the newest aggregate at that boundary. */
export function scheduleQueuedDraft(take: () => TeammateDraft | null, send: (draft: TeammateDraft) => void): () => void {
  const timer = setTimeout(() => { const draft = take(); if (draft) send(draft); }, 0);
  return () => clearTimeout(timer);
}
