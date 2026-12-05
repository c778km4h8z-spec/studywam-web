import { useState } from "react";
import ReviewItemList from "../review/ReviewItemList.tsx";
import { reviewItemKey, type ReviewItemView } from "../review/reviewQueue.ts";
import { reviewChatCopy as copy } from "../copy/reviewChat.ts";

export type ShelfReviewListsProps = {
  /** buildReviewQueue's lists: today's due items and the mastered ones. */
  dueItems: readonly ReviewItemView[];
  masteredItems: readonly ReviewItemView[];
  /** Deletes the wrong-book entry or card behind an item (the same delete the notebook uses). */
  onDelete: (item: ReviewItemView) => Promise<boolean> | boolean;
};

/**
 * The shelf's "Due for review" and "Mastered" lists (F19 R3, D-2). They are for looking and deleting only: the review itself
 * happens in the teacher conversation, started from the shelf's "Start review".
 */
export default function ShelfReviewLists({ dueItems, masteredItems, onDelete }: ShelfReviewListsProps) {
  const [deletingKey, setDeletingKey] = useState("");
  const [error, setError] = useState("");
  if (dueItems.length === 0 && masteredItems.length === 0) return null;
  const handleDelete = async (item: ReviewItemView) => {
    if (deletingKey) return;
    setDeletingKey(reviewItemKey(item));
    setError("");
    try {
      if (await onDelete(item) === false) setError(copy.shelfDeleteFailed);
    } catch {
      setError(copy.shelfDeleteFailed);
    } finally {
      setDeletingKey("");
    }
  };
  return (
    <section className="msc-shelf-review-lists paper-review-lists paper-notebook" aria-label={copy.shelfListsLabel}>
      {error && <p className="msc-error-msg" role="status" aria-live="polite">{error}</p>}
      {dueItems.length > 0 && <p className="paper-meta">{copy.shelfDueNote}</p>}
      <ReviewItemList title={copy.shelfDue} items={dueItems} onDelete={handleDelete} deletingKey={deletingKey} />
      <ReviewItemList title={copy.shelfMastered} items={masteredItems} future collapsible onDelete={handleDelete} deletingKey={deletingKey} />
    </section>
  );
}
