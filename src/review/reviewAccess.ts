/** Whether this account can run a review item. Same gates as the review queue's executable count (the sidebar badge). */
export function canReviewWrongBook(hasFeature: (key: string) => boolean): boolean {
  return hasFeature("wrongBook") && hasFeature("solve");
}

export function canReviewCards(hasFeature: (key: string) => boolean): boolean {
  return hasFeature("flashcards");
}

/** True when at least one kind of due item can be started. A plan with neither leaves the count at 0 and hides the prompt. */
export function canExecuteReview(hasFeature: (key: string) => boolean): boolean {
  return canReviewWrongBook(hasFeature) || canReviewCards(hasFeature);
}
