import { useEffect, useRef, useState } from "react";
import type useReviewRuntime from "./useReviewRuntime.ts";
import type useSolveSession from "../solve/useSolveSession.ts";
import type useExplainSession from "../explain/useExplainSession.ts";
import type useExplainNavigation from "../explain/useExplainNavigation.ts";
import { studentExplanationFromMessages, transcriptReference } from "../explain/explainContext.ts";
import { reviewItemKey, type ReviewItemView } from "./reviewQueue.ts";
import type { ReviewScoreResult } from "./reviewController.ts";
import { storedProblemText } from "../study/questionLabel.ts";
import { reviewCopy } from "../copy/review.ts";

type Props = {
  ownerId: string;
  launchAttemptId?: string;
  // F19 R3: no longer wired in App (the review runs in the teacher conversation); kept for the explain page's review types.
  runtime: Pick<ReturnType<typeof useReviewRuntime>, "reviewQueue"> & { startReviewWrong: (item: ReviewItemView) => Promise<unknown> };
  solve: ReturnType<typeof useSolveSession>;
  explain: ReturnType<typeof useExplainSession>;
  problemText: string;
  chatInput: string;
  openContext: ReturnType<typeof useExplainNavigation>["openExplainContext"];
  openStandalone: (item: ReviewItemView) => void;
  navigate: (tab: string) => void;
  finishWrong: (id: string, quality: number) => Promise<{ ok: boolean; reviewSaved: boolean }>;
};

export default function useReviewExplainBridge({ ownerId, launchAttemptId, runtime, solve, explain, problemText, chatInput, openContext, openStandalone, navigate, finishWrong }: Props) {
  const [link, setLink] = useState<{ ownerId: string; key: string; attemptId: string; sourceKey: string } | null>(null);
  const state = runtime.reviewQueue.snapshot;
  const current = state.currentItem;
  const latest = useRef({ ownerId, key: current ? reviewItemKey(current) : "" });
  latest.current = { ownerId, key: current ? reviewItemKey(current) : "" };
  useEffect(() => {
    if (link && (link.ownerId !== ownerId || link.key !== latest.current.key || state.phase === "complete" || state.phase === "idle")) setLink(null);
  }, [ownerId, current?.id, current?.kind, state.phase, link]);
  const bound = link?.ownerId === ownerId && link.key === latest.current.key
    && state.phase === "active" && !current?.locked;
  const launch = (item: ReviewItemView) => {
    if (state.phase !== "active" || !current || reviewItemKey(item) !== reviewItemKey(current)) {
      openStandalone(item);
      return;
    }
    const isCurrentRedo = item.kind === "wrong" && solve.activeEntryId === item.id;
    const workingImages = isCurrentRedo ? [
      ...solve.conversation.slice(1).filter(message => message.role === "user").flatMap(message => message.imageObjects || []),
      ...solve.chatImages,
    ] : [];
    const images = isCurrentRedo ? [...solve.problemImages, ...workingImages].filter((image, index, values) => values.findIndex(other => other.base64 === image.base64) === index) : [];
    const studentExplanation = isCurrentRedo ? [studentExplanationFromMessages(solve.conversation), solve.redoRecall, chatInput].filter(Boolean).filter((text, index, values) => values.indexOf(text) === index).join("\n\n") : "";
    const sourceKey = JSON.stringify([problemText, studentExplanation, images.map(image => image.base64)]);
    const attemptId = bound && link.sourceKey === sourceKey ? link.attemptId : crypto.randomUUID();
    setLink({ ownerId, key: reviewItemKey(item), attemptId, sourceKey });
    openContext({ kind: item.kind, id: item.id }, {
      origin: "review", reviewAttemptId: attemptId,
      ...(isCurrentRedo ? {
        problemText: storedProblemText(problemText),
        subjectKey: solve.activeSubject,
        studentExplanation,
        images,
        historyReference: transcriptReference({ messages: solve.conversation }) + (workingImages.length ? `\nThe first ${solve.problemImages.length} attached images are the original question; the remaining ${workingImages.length} images are the student's working for THIS attempt.` : ""),
      } : { studentExplanation: "" }),
    });
  };
  const inExplain = bound && launchAttemptId === link.attemptId && explain.context?.reviewAttemptId === link.attemptId;
  const onReturn = async () => {
    if (!current) return;
    if (current.kind === "wrong") await runtime.startReviewWrong(current);
    else navigate("review");
  };
  const score = async (quality: number): Promise<ReviewScoreResult> => {
    if (!inExplain || !current || !explain.feedback || explain.busy) return { ok: false, reason: "not-current" };
    if (current.kind === "wrong" && solve.activeEntryId === current.id && solve.getActiveSessionId()) {
      const result = await finishWrong(current.id, quality);
      return result.ok ? { ok: true } : { ok: false, error: reviewCopy.saveFailed };
    }
    const result = await runtime.reviewQueue.scoreCurrent(quality);
    if (result.ok && latest.current.ownerId === ownerId) navigate("review");
    // Never use this callback to rate a different item after a route/account change.
    if (latest.current.ownerId !== ownerId) return { ok: false, reason: "cancelled" };
    return result;
  };
  return {
    checkpointLink: link?.ownerId === ownerId && link.key === latest.current.key && ["active", "paused"].includes(state.phase) ? link : undefined,
    restoreLink: (saved: typeof link) => { if (saved?.ownerId === ownerId) setLink(saved); },
    launch,
    openFromSolve: current?.kind === "wrong" && current.id === solve.activeEntryId ? () => launch(current) : undefined,
    controls: inExplain && current ? {
      session: { index: state.currentIndex, total: state.queue.length,
        onPause: () => { runtime.reviewQueue.pause(); navigate("review"); },
        onSkip: () => { if (runtime.reviewQueue.skipCurrent().ok) navigate("review"); } },
      onReturn, onScore: score,
    } : undefined,
  };
}
