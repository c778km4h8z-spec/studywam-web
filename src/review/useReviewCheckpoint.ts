import { useEffect, useRef, useState } from "react";
import type useReviewRuntime from "./useReviewRuntime.ts";
import type useSolveSession from "../solve/useSolveSession.ts";
import type useExplainSession from "../explain/useExplainSession.ts";
import type useReviewExplainBridge from "./useReviewExplainBridge.ts";
import { clearReviewCheckpoint, readReviewCheckpoint, writeReviewCheckpoint, reviewCheckpointGeneration, type ReviewCheckpoint } from "./reviewCheckpoint.ts";
import { reviewItemKey } from "./reviewQueue.ts";
import { reviewCopy } from "../copy/review.ts";
import type { WrongBookEntry } from "../study/runtimeTypes.ts";

export type ReviewStorageStatus = { loading: boolean; message: string; error: boolean; retry: () => void };
type Props = {
  ownerId: string; dataReady: boolean; tab: string; entries: WrongBookEntry[];
  queue: ReturnType<typeof useReviewRuntime>["reviewQueue"];
  solve: ReturnType<typeof useSolveSession>;
  explain: ReturnType<typeof useExplainSession>;
  bridge: ReturnType<typeof useReviewExplainBridge>;
  redoRef: React.MutableRefObject<{ kind: string; id: string; ownerId: string } | null>;
  navigate: (tab: string) => void;
};

export default function useReviewCheckpoint(props: Props): ReviewStorageStatus {
  const { ownerId, dataReady, queue, solve, explain, bridge } = props;
  const latest = useRef(props); latest.current = props;
  const [loadedOwner, setLoadedOwner] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [saveAttempt, setSaveAttempt] = useState(0);
  const [notice, setNotice] = useState({ message: "", error: false, readFailed: false });
  const hadCheckpoint = useRef(false);
  const sequence = useRef(0);

  useEffect(() => {
    if (!dataReady || !ownerId) return;
    let cancelled = false;
    setLoadedOwner("");
    hadCheckpoint.current = false;
    void readReviewCheckpoint(ownerId).then(saved => {
      if (cancelled || latest.current.ownerId !== ownerId) return;
      const current = latest.current;
      if (saved && current.queue.restore(saved.queue)) {
        hadCheckpoint.current = true;
        const item = current.queue.readSnapshot().currentItem;
        const entry = item?.kind === "wrong" ? current.entries.find(entry => entry.id === item.id) : undefined;
        if (entry && saved.solve?.ownerId === ownerId && saved.solve.entryId === entry.id
          && current.solve.restoreReviewDraft(saved.solve, entry)) {
          current.redoRef.current = { kind: "wrong", id: entry.id, ownerId };
        }
        if (item && saved.explain?.ownerId === ownerId && saved.explainLink?.ownerId === ownerId
          && saved.explainLink.key === reviewItemKey(item) && saved.explain.context.reviewAttemptId === saved.explainLink.attemptId) {
          current.explain.restoreReviewDraft(saved.explain);
          current.bridge.restoreLink(saved.explainLink);
        }
        if (["solve", "explain"].includes(current.tab)) current.navigate("review");
      }
      setNotice({ message: "", error: false, readFailed: false });
      setLoadedOwner(ownerId);
    }).catch(() => {
      if (cancelled || latest.current.ownerId !== ownerId) return;
      setNotice({ message: reviewCopy.restoreFailed, error: true, readFailed: true });
      setLoadedOwner(ownerId);
    });
    return () => { cancelled = true; sequence.current++; };
  }, [ownerId, dataReady, loadAttempt]);

  const link = bridge.checkpointLink;
  useEffect(() => {
    if (loadedOwner !== ownerId || !dataReady) return;
    const state = queue.snapshot;
    if (state.phase === "idle" && !hadCheckpoint.current) return;
    const revision = ++sequence.current;
    const current = state.currentItem;
    const keepDraft = state.phase === "active" || state.phase === "paused";
    const record: ReviewCheckpoint = {
      version: 1, ownerId, updatedAt: new Date().toISOString(), queue: state,
      ...(keepDraft && current?.kind === "wrong" && solve.reviewDraft?.entryId === current.id && solve.reviewDraft.ownerId === ownerId ? { solve: solve.reviewDraft } : {}),
      ...(keepDraft && current && link?.ownerId === ownerId && link.key === reviewItemKey(current)
        && explain.reviewDraft?.context.reviewAttemptId === link.attemptId && explain.reviewDraft.ownerId === ownerId
        ? { explain: explain.reviewDraft, explainLink: link } : {}),
    };
    const writeGeneration = reviewCheckpointGeneration(ownerId);
    let started = false;
    const save = () => {
      if (started) return;
      started = true;
      const pending = state.phase === "idle" ? clearReviewCheckpoint(ownerId) : writeReviewCheckpoint(record, writeGeneration);
      void pending.then(() => {
        if (sequence.current !== revision || latest.current.ownerId !== ownerId) return;
        hadCheckpoint.current = state.phase !== "idle";
        setNotice({ message: state.phase === "idle" ? "" : reviewCopy.draftSaved, error: false, readFailed: false });
      }).catch(() => {
        if (sequence.current === revision && latest.current.ownerId === ownerId) setNotice({ message: reviewCopy.draftFailed, error: true, readFailed: false });
      });
    };
    setNotice({ message: reviewCopy.savingDraft, error: false, readFailed: false });
    const timer = setTimeout(save, 250);
    const onHide = () => { if (document.visibilityState === "hidden") save(); };
    window.addEventListener("pagehide", save); document.addEventListener("visibilitychange", onHide);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pagehide", save); document.removeEventListener("visibilitychange", onHide);
    };
  }, [loadedOwner, ownerId, dataReady, queue.snapshot, solve.reviewDraft, explain.reviewDraft, link, saveAttempt]);

  const loading = !dataReady || loadedOwner !== ownerId;
  return { loading, message: loading ? reviewCopy.restoring : notice.message, error: !loading && notice.error,
    retry: () => notice.readFailed && queue.snapshot.phase === "idle" ? setLoadAttempt(value => value + 1) : setSaveAttempt(value => value + 1) };
}
