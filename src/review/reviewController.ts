import { restoreReviewQueue } from "./restoreReviewQueue.ts";
import { reviewItemKey, type ReviewItemView } from "./reviewQueue.ts";
import { reviewCopy } from "../copy/review.ts";

export type ReviewControllerPhase = "idle" | "active" | "paused" | "complete";

export type ReviewControllerSnapshot = {
  phase: ReviewControllerPhase;
  queue: ReviewItemView[];
  currentIndex: number;
  currentItem: ReviewItemView | null;
  completedCount: number;
  skippedCount: number;
  scoredKeys: string[];
  pendingKey: string | null;
  error: string;
};

export type ReviewScoreResult = {
  ok: boolean;
  busy?: boolean;
  reason?: "empty" | "not-current" | "locked" | "persist-failed" | "cancelled";
  error?: string;
};

type Listener = () => void;

function emptySnapshot(): ReviewControllerSnapshot {
  return {
    phase: "idle",
    queue: [],
    currentIndex: 0,
    currentItem: null,
    completedCount: 0,
    skippedCount: 0,
    scoredKeys: [],
    pendingKey: null,
    error: "",
  };
}

function withCurrent(state: ReviewControllerSnapshot): ReviewControllerSnapshot {
  const currentItem = state.queue[state.currentIndex] || null;
  return { ...state, currentItem, queue: state.queue.slice(), scoredKeys: state.scoredKeys.slice() };
}

function sameItem(left: ReviewItemView | null, right: ReviewItemView | null): boolean {
  return Boolean(left && right && reviewItemKey(left) === reviewItemKey(right));
}

/**
 * Live queue state, restored only after reconciling persisted review counts.
 */
export function createReviewController(initialItems: readonly ReviewItemView[] = []) {
  let state = emptySnapshot();
  let availableItems = initialItems.slice();
  let generation = 0;
  let pendingToken: { key: string; generation: number } | null = null;
  const listeners = new Set<Listener>();

  const emit = () => listeners.forEach((listener) => listener());
  const setState = (next: ReviewControllerSnapshot) => {
    state = withCurrent(next);
    emit();
  };
  const advance = (kind: "scored" | "skipped") => {
    const nextIndex = state.currentIndex + 1;
    setState({
      ...state,
      phase: nextIndex >= state.queue.length ? "complete" : "active",
      currentIndex: nextIndex,
      completedCount: state.completedCount + (kind === "scored" ? 1 : 0),
      skippedCount: state.skippedCount + (kind === "skipped" ? 1 : 0),
      error: "",
      pendingKey: null,
    });
  };

  return {
    getSnapshot(): ReviewControllerSnapshot {
      return withCurrent(state);
    },

    subscribe(listener: Listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    setAvailableItems(items: readonly ReviewItemView[]) {
      availableItems = items.slice();
      if (state.phase === "idle" || state.phase === "complete") return;
      const byKey = new Map(items.map((item) => [reviewItemKey(item), item]));
      // Preserve the processed prefix. Deleting the last pending item must not
      // jump backwards to a previously completed or skipped item.
      const past = state.queue.slice(0, state.currentIndex);
      const pending = state.queue.slice(state.currentIndex).flatMap(item => {
        const updated = byKey.get(reviewItemKey(item));
        if (pendingToken?.key === reviewItemKey(item)) return [updated || item];
        const recorded = updated && typeof item.reviewCount === "number" && typeof updated.reviewCount === "number" && updated.reviewCount > item.reviewCount;
        return updated && (updated.status === "active" || recorded) ? [{ ...updated, reviewCount: item.reviewCount }] : [];
      });
      setState({ ...state, queue: [...past, ...pending], currentIndex: past.length,
        phase: pending.length ? state.phase : "complete", pendingKey: pendingToken?.key || null });
    },

    restore(value: unknown): boolean {
      const restored = restoreReviewQueue(value, availableItems);
      if (!restored) return false;
      generation += 1; pendingToken = null;
      setState(restored);
      return true;
    },

    finish(): ReviewScoreResult {
      if (pendingToken) return { ok: false, busy: true };
      if (!["active", "paused"].includes(state.phase)) return { ok: false, reason: "empty" };
      setState({ ...state, phase: "complete", pendingKey: null });
      return { ok: true };
    },

    start(items: readonly ReviewItemView[] = availableItems): ReviewControllerSnapshot {
      generation += 1;
      pendingToken = null;
      const queue = items.filter((item) => item.status === "active" && !item.locked).slice();
      setState({
        ...emptySnapshot(),
        phase: queue.length ? "active" : "complete",
        queue,
      });
      return withCurrent(state);
    },

    pause(): ReviewControllerSnapshot {
      if (state.phase === "active" && !pendingToken) setState({ ...state, phase: "paused" });
      return withCurrent(state);
    },

    resume(): ReviewControllerSnapshot {
      if (state.phase === "paused") setState({ ...state, phase: "active", error: "" });
      return withCurrent(state);
    },

    reset(): ReviewControllerSnapshot {
      generation += 1;
      pendingToken = null;
      setState(emptySnapshot());
      return withCurrent(state);
    },

    skipCurrent(): ReviewScoreResult {
      if (!state.currentItem || !["active", "paused"].includes(state.phase)) {
        return { ok: false, reason: "empty" };
      }
      if (pendingToken) return { ok: false, busy: true };
      if (state.phase === "paused") return { ok: false, reason: "not-current" };
      advance("skipped");
      return { ok: true };
    },

    async scoreCurrent(
      quality: number,
      persist: (item: ReviewItemView, quality: number) => Promise<boolean> | boolean,
      canExecute: (item: ReviewItemView) => boolean = (item) => !item.locked,
    ): Promise<ReviewScoreResult> {
      const current = state.currentItem;
      if (!current || state.phase !== "active") return { ok: false, reason: "empty" };
      if (pendingToken) return { ok: false, busy: true };
      const key = reviewItemKey(current);
      const authoritative = availableItems.find(item => reviewItemKey(item) === key);
      if (typeof current.reviewCount === "number" && typeof authoritative?.reviewCount === "number" && authoritative.reviewCount > current.reviewCount) {
        state = { ...state, scoredKeys: [...state.scoredKeys, key] };
        advance("scored");
        return { ok: true };
      }
      if (!canExecute(current)) {
        const error = reviewCopy.locked;
        setState({ ...state, error });
        return { ok: false, reason: "locked", error };
      }
      const token = { key, generation };
      pendingToken = token;
      setState({ ...state, pendingKey: key, error: "" });
      try {
        const saved = await persist(current, quality);
        if (pendingToken !== token || generation !== token.generation || !sameItem(state.currentItem, current)) {
          return { ok: false, reason: "cancelled" };
        }
        if (saved !== true) {
          const error = reviewCopy.saveFailed;
          setState({ ...state, pendingKey: null, error });
          return { ok: false, reason: "persist-failed", error };
        }
        state = {
          ...state,
          scoredKeys: [...state.scoredKeys, key],
        };
        pendingToken = null;
        advance("scored");
        return { ok: true };
      } catch {
        const error = reviewCopy.saveFailed;
        if (pendingToken === token) {
          pendingToken = null;
          setState({ ...state, pendingKey: null, error });
        }
        return { ok: false, reason: "persist-failed", error };
      } finally {
        if (pendingToken === token) pendingToken = null;
      }
    },

    /** Used by the real wrong-book redo flow after its own persistence succeeds. */
    markCurrentScored(item: Pick<ReviewItemView, "kind" | "id">): ReviewScoreResult {
      if (!state.currentItem) return { ok: false, reason: "empty" };
      if (reviewItemKey(state.currentItem) !== reviewItemKey(item)) {
        return { ok: false, reason: "not-current" };
      }
      if (pendingToken) return { ok: false, busy: true };
      const key = reviewItemKey(item);
      state = { ...state, scoredKeys: [...state.scoredKeys, key] };
      advance("scored");
      return { ok: true };
    },

    remove(item: Pick<ReviewItemView, "kind" | "id">): ReviewScoreResult {
      if (pendingToken) return { ok: false, busy: true };
      const key = reviewItemKey(item);
      const index = state.queue.findIndex((candidate) => reviewItemKey(candidate) === key);
      if (index < 0) return { ok: false, reason: "not-current" };
      if (index < state.currentIndex) return { ok: true };
      const nextQueue = state.queue.filter((_candidate, candidateIndex) => candidateIndex !== index);
      const nextIndex = index < state.currentIndex ? state.currentIndex - 1 : state.currentIndex;
      setState({
        ...state,
        queue: nextQueue,
        currentIndex: nextIndex,
        phase: nextIndex >= nextQueue.length ? "complete" : state.phase,
        error: "",
      });
      return { ok: true };
    },

    removeCurrent(): ReviewScoreResult {
      return state.currentItem ? this.remove(state.currentItem) : { ok: false, reason: "empty" };
    },
  };
}

export type ReviewController = ReturnType<typeof createReviewController>;
