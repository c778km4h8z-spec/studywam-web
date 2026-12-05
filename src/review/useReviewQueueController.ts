import { reviewItemKey } from "./reviewQueue.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  createReviewController,
  type ReviewController,
} from "./reviewController.ts";
import type { ReviewItemView } from "./reviewQueue.ts";

type Props = {
  ownerId: string;
  availableItems: readonly ReviewItemView[];
  startItems: readonly ReviewItemView[];
  onScore: (item: ReviewItemView, quality: number) => Promise<boolean> | boolean;
  canExecute?: (item: ReviewItemView) => boolean;
};

export default function useReviewQueueController({
  ownerId,
  availableItems,
  startItems,
  onScore,
  canExecute,
}: Props) {
  const [revision, setRevision] = useState(0);
  const controllerRef = useRef<ReviewController | null>(null);
  const callbacksRef = useRef({ onScore, canExecute });
  const ownerRef = useRef(ownerId);
  callbacksRef.current = { onScore, canExecute };

  if (!controllerRef.current) controllerRef.current = createReviewController(availableItems);
  const controller = controllerRef.current;

  useEffect(() => controller.subscribe(() => setRevision((value) => value + 1)), [controller]);

  useEffect(() => {
    if (ownerRef.current === ownerId) return;
    ownerRef.current = ownerId;
    controller.reset();
  }, [controller, ownerId]);

  useEffect(() => {
    controller.setAvailableItems(availableItems);
  }, [availableItems, controller]);

  const snapshot = useMemo(() => controller.getSnapshot(), [controller, revision]);
  return {
    snapshot,
    readSnapshot: () => controller.getSnapshot(),
    restore: (value: unknown) => controller.restore(value),
    finish: () => controller.finish(),
    start: (item?: ReviewItemView) => controller.start(item ? startItems.filter(candidate => reviewItemKey(candidate) === reviewItemKey(item)) : startItems),
    pause: () => controller.pause(),
    resume: () => controller.resume(),
    reset: () => controller.reset(),
    skipCurrent: () => controller.skipCurrent(),
    markCurrentScored: (item: Pick<ReviewItemView, "kind" | "id">) => controller.markCurrentScored(item),
    remove: (item: Pick<ReviewItemView, "kind" | "id">) => controller.remove(item),
    removeCurrent: () => controller.removeCurrent(),
    scoreCurrent: (quality: number) => controller.scoreCurrent(
      quality,
      (item, itemQuality) => callbacksRef.current.onScore(item, itemQuality),
      (item) => callbacksRef.current.canExecute?.(item) ?? !item.locked,
    ),
  };
}
