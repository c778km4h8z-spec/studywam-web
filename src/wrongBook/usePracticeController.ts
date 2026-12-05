import { useEffect, useRef, useState } from "react";
import { notebooksCopy } from "../copy/notebooks.ts";
import { useFeatureAuth } from "../community/useFeatureAuth.ts";
import { featureRequest, type RequestOptions } from "../community/request.ts";
import { getWrongBookImage } from "../localStudyStorage.ts";
import { readStoredImage } from "../images/imageCompression.ts";
import {
  MAX_PRACTICE_IMAGES,
  type PracticeReplaceIntent,
} from "../../shared/practiceGeneration.ts";
import {
  applyClearQuestions,
  decorateJobs,
  entryImages,
  questionKey,
  questionStem,
  reconcileReplacePending,
  removeQuestionRefs,
  shouldKeepPolling,
  updateJobQuestion,
  type PracticeJob,
  type PracticeQuestion,
  type PracticeQuestionRef,
  type PracticeSourceEntry,
  type ReplacePendingEntry,
} from "./practiceJobs.ts";
import { wrongBookCopy } from "../copy/wrongBook.ts";
// 发给服务端的学科是存储用的中文标签（出题提示词按它选学科）。
import { SUBJECT_LABELS } from "../study/subjects.ts";

/**
 * Practice（「根据错题出题」）的 job controller。
 *
 * Phase 5 把出题的任务生命周期从 PracticeGenerator 的组件体里搬到这里：提交、
 * 轮询、恢复、换题、删除、清空都归它管，PracticeGenerator 只剩视图。
 *
 * 任务本身的事实来源一直是服务端：进入页面先 `action: "list"` 拉一次，队列里还有
 * queued/running 的任务时每 3 秒续拉一次，卸载时 abort 并停表。所以离开
 * /wrong-book 再回来是"按服务端状态恢复"，不是"从组件里找回来"——React 组件的
 * 生命周期不是任务的事实来源。
 *
 * 请求形状、action 名称、扣量/退量语义一律保持不变。
 */

type FeatureError = { message?: string; reason?: string };

function asFeatureError(value: unknown): FeatureError {
  return typeof value === "object" && value !== null ? value as FeatureError : {};
}

export default function usePracticeController({
  subject,
  selectedEntries,
  onClearSelection,
  onAddToWrongBook,
  onUsageChange,
}: {
  subject: string;
  selectedEntries: PracticeSourceEntry[];
  onClearSelection: () => void;
  onAddToWrongBook?:
    | ((payload: { question: PracticeQuestion; job: PracticeJob }) => Promise<{ entryId?: string } | null | undefined>)
    | null;
  onUsageChange?: (() => unknown) | null;
}) {
  const { accessToken, refreshSession, user } = useFeatureAuth();
  const [count, setCount] = useState(3);
  const [difficultyStrategy, setDifficultyStrategy] = useState("similar");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [jobs, setJobs] = useState<PracticeJob[]>([]);
  const [manageMode, setManageMode] = useState(false);
  const [selectedQuestionKeys, setSelectedQuestionKeys] = useState<Set<string>>(() => new Set());
  const [actionBusy, setActionBusy] = useState("");
  const [replaceOpenKey, setReplaceOpenKey] = useState("");
  const [replacePending, setReplacePending] = useState<Record<string, ReplacePendingEntry>>({});
  const pendingId = useRef<string | null>(null),
    alive = useRef(true),
    lock = useRef(false),
    pollNeeded = useRef(true);
  const replaceOperationIds = useRef(new Map<string, string>());
  const replacePendingRef = useRef(replacePending);
  const options: RequestOptions = { accessToken, getSession: refreshSession };

  useEffect(() => {
    replacePendingRef.current = replacePending;
  }, [replacePending]);

  // 任务恢复：挂载时按服务端状态重建队列，并只在还有未完成任务时继续轮询。
  useEffect(() => {
    alive.current = true;
    const c = new AbortController();
    let fetching = false;
    const load = async () => {
      if (fetching || c.signal.aborted) return;
      fetching = true;
      try {
        const d = await featureRequest(
          "practice-generation",
          { action: "list" },
          { ...options, signal: c.signal },
        );
        if (!c.signal.aborted) {
          const nextJobs = decorateJobs(d.jobs || []);
          const nextReplacements: Array<{ id: string; status?: string; note?: string }> | null =
            Array.isArray(d.replacements) ? d.replacements : null;
          setJobs(nextJobs);
          const reconciled = reconcileReplacePending(
            replacePendingRef.current,
            nextJobs,
            nextReplacements,
          );
          setReplacePending(reconciled.pending);
          if (reconciled.failedNote) setError(reconciled.failedNote);
          pollNeeded.current = shouldKeepPolling(nextJobs, reconciled.pending);
        }
      } catch (e) {
        if (!c.signal.aborted) setError(asFeatureError(e).message || "");
      } finally {
        fetching = false;
      }
    };
    void load();
    const timer = setInterval(() => {
      if (pollNeeded.current) void load();
    }, 3000);
    // 离开 /wrong-book 时安全停表：abort 掉在途请求，不留第二份轮询。
    return () => {
      alive.current = false;
      c.abort();
      clearInterval(timer);
    };
  }, [user?.id, accessToken]);

  const active = jobs.some((j) => ["queued", "running"].includes(j.status));
  const totalImages = selectedEntries.reduce(
    (sum, entry) => sum + entryImages(entry).length,
    0,
  );
  const tooManyImages = totalImages > MAX_PRACTICE_IMAGES;
  const canSubmit =
    selectedEntries.length > 0 && !tooManyImages && !busy && !active;
  const questionCount = jobs.reduce((sum, job) => sum + job.questions.length, 0);
  const selectedCount = selectedQuestionKeys.size;

  async function generate() {
    if (lock.current || !canSubmit) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const sources: Array<{
        id: string;
        problem: string;
        chapter: string;
        category: string;
        images: string[];
      }> = [];
      for (const entry of selectedEntries) {
        const images: string[] = [];
        for (const id of entryImages(entry)) {
          const stored = await getWrongBookImage(user?.id, id);
          if (!stored?.blob)
            throw new Error(
              wrongBookCopy.practiceImageMissing,
            );
          images.push((await readStoredImage(stored.blob)).dataUrl);
        }
        sources.push({
          id: entry.id,
          problem: entry.problem || "",
          chapter: entry.chapter || "",
          category: entry.category || "",
          images,
        });
      }
      if (!alive.current) return;
      // 同一批选择只申请一个请求 id：重复点击或中途刷新都不会重复扣量。
      pendingId.current ||= crypto.randomUUID();
      const d = await featureRequest(
        "practice-generation",
        {
          action: "submit",
          id: pendingId.current,
          subject: SUBJECT_LABELS[subject] || subject,
          count,
          difficultyStrategy,
          sources,
        },
        options,
      );
      if (!alive.current) return;
      pollNeeded.current = true;
      setJobs((old) => decorateJobs([d.job, ...old.filter((j) => j.id !== d.job.id)]));
      pendingId.current = null;
      setNotice(wrongBookCopy.practiceSubmitted);
      onClearSelection();
    } catch (e) {
      if (alive.current) {
        const failure = asFeatureError(e);
        if (failure.reason === "network_error") {
          pollNeeded.current = true;
          setNotice(wrongBookCopy.practiceReconnecting);
        }
        setError(failure.message || "");
      }
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }

  /** 改出题数量或难度就换一个请求编号：那是另一次任务，不该复用上一次的去重 id。 */
  function resetPendingSubmitId() {
    pendingId.current = null;
  }

  function setQuestionSelection(key: string, selected: boolean) {
    setSelectedQuestionKeys((current) => {
      const next = new Set(current);
      if (selected) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  function allQuestionRefs(): PracticeQuestionRef[] {
    return jobs.flatMap((job) => job.questions.map((question, index) => ({
      jobId: job.id,
      questionKey: questionKey(job, question, index),
    })));
  }

  async function markGeneratedQuestionAdded(job: PracticeJob, question: PracticeQuestion, entryId: string) {
    const key = questionKey(job, question, 0);
    try {
      await featureRequest(
        "practice-generation",
        { action: "mark_added", jobId: job.id, questionKey: key, wrongBookEntryId: entryId },
        options,
      );
      setJobs((old) => updateJobQuestion(old, job.id, key, {
        generatedId: key,
        wrongBookEntryId: entryId,
      }));
      return true;
    } catch {
      // The local wrong-book entry is already durable. Retrying is idempotent
      // because App looks up generatedQuestionId before inserting.
      setJobs((old) => updateJobQuestion(old, job.id, key, {
        generatedId: key,
        wrongBookEntryId: entryId,
      }));
      setNotice(notebooksCopy.saveActions.generatedSyncFailed);
      return false;
    }
  }

  async function addGeneratedQuestion(job: PracticeJob, question: PracticeQuestion) {
    if (typeof onAddToWrongBook !== "function") throw new Error(wrongBookCopy.practiceCannotSave);
    const key = questionKey(job, question, 0);
    setActionBusy(`add:${key}`);
    try {
      const result = await onAddToWrongBook({ question, job });
      if (!result?.entryId) return null;
      const synced = await markGeneratedQuestionAdded(job, question, result.entryId);
      return { ...result, synced };
    } finally {
      if (alive.current) setActionBusy("");
    }
  }

  async function addSelectedQuestions() {
    const refs = allQuestionRefs().filter((ref) => selectedQuestionKeys.has(ref.questionKey));
    if (refs.length === 0) return;
    setActionBusy("bulk-add");
    setError("");
    let success = 0;
    let failedCount = 0;
    let unsynced = 0;
    let cancelled = false;
    try {
      for (const ref of refs) {
        const job = jobs.find((item) => item.id === ref.jobId);
        const question = job?.questions.find((item, index) => questionKey(job, item, index) === ref.questionKey);
        if (!job || !question) continue;
        try {
          const result = await addGeneratedQuestion(job, question);
          if (!result) {
            cancelled = true;
            break;
          }
          success += 1;
          if (!result.synced) unsynced += 1;
        } catch {
          failedCount += 1;
        }
      }
      if (!cancelled) setSelectedQuestionKeys(new Set());
      if (success || failedCount) {
        setNotice(wrongBookCopy.practiceBulkDone(success, failedCount, unsynced > 0));
      }
    } finally {
      setActionBusy("");
    }
  }

  async function deleteQuestions(refs: PracticeQuestionRef[], confirmation?: string) {
    if (refs.length === 0) return;
    if (confirmation && !window.confirm(confirmation)) return;
    setActionBusy("delete");
    setError("");
    try {
      await featureRequest("practice-generation", { action: "delete_questions", refs }, options);
      setJobs((old) => removeQuestionRefs(old, refs));
      setSelectedQuestionKeys(new Set());
      setNotice(notebooksCopy.generatedPractice.deleteDone(refs.length));
    } catch (requestError) {
      setError(asFeatureError(requestError).message || "");
    } finally {
      if (alive.current) setActionBusy("");
    }
  }

  async function clearQuestions(onlyUnlinked: boolean) {
    const confirmation = onlyUnlinked
      ? notebooksCopy.generatedPractice.cleanupConfirm
      : notebooksCopy.generatedPractice.clearConfirm;
    if (!window.confirm(confirmation)) return;
    setActionBusy(onlyUnlinked ? "clear-unlinked" : "clear-all");
    setError("");
    try {
      await featureRequest("practice-generation", { action: "clear_questions", onlyUnlinked }, options);
      setJobs((old) => applyClearQuestions(old, onlyUnlinked));
      setSelectedQuestionKeys(new Set());
      setNotice(onlyUnlinked ? notebooksCopy.generatedPractice.cleanupDone : notebooksCopy.generatedPractice.clearDone);
    } catch (requestError) {
      setError(asFeatureError(requestError).message || "");
    } finally {
      if (alive.current) setActionBusy("");
    }
  }

  async function replaceQuestion(
    job: PracticeJob,
    question: PracticeQuestion,
    intent: PracticeReplaceIntent,
  ) {
    const key = questionKey(job, question, 0);
    const operationKey = `${job.id}:${key}`;
    const operationId = replaceOperationIds.current.get(operationKey) || crypto.randomUUID();
    replaceOperationIds.current.set(operationKey, operationId);
    setReplacePending((current) => ({ ...current, [key]: { operationId, oldStem: questionStem(question) } }));
    setReplaceOpenKey("");
    setError("");
    setNotice(wrongBookCopy.replaceChecking);
    pollNeeded.current = true;
    try {
      const data = await featureRequest(
        "practice-generation",
        { action: "replace", id: operationId, jobId: job.id, questionKey: key, intent },
        options,
      );
      if (data.replacement?.status === "failed") {
        replaceOperationIds.current.delete(operationKey);
        setReplacePending((current) => {
          const next = { ...current };
          delete next[key];
          return next;
        });
        setError(data.replacement.note || wrongBookCopy.replaceFailed);
        return;
      }
      void onUsageChange?.();
      setNotice(wrongBookCopy.replaceSubmitted);
    } catch (requestError) {
      const failure = asFeatureError(requestError);
      if (failure.reason !== "network_error") setError(failure.message || "");
      setNotice(wrongBookCopy.replaceReconnecting);
      // Keep operationId so the next click replays the same fixed-cost operation.
      setReplacePending((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
    }
  }

  return {
    count,
    setCount,
    difficultyStrategy,
    setDifficultyStrategy,
    busy,
    error,
    notice,
    jobs,
    manageMode,
    setManageMode,
    selectedQuestionKeys,
    setSelectedQuestionKeys,
    actionBusy,
    replaceOpenKey,
    setReplaceOpenKey,
    replacePending,
    active,
    totalImages,
    tooManyImages,
    canSubmit,
    questionCount,
    selectedCount,
    generate,
    resetPendingSubmitId,
    setQuestionSelection,
    allQuestionRefs,
    addGeneratedQuestion,
    addSelectedQuestions,
    deleteQuestions,
    clearQuestions,
    replaceQuestion,
  };
}
