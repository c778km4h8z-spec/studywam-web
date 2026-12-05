import { useState } from "react";
import type { QueuedQuestion } from "./questionQueue.ts";

/**
 * 整页作业拆出来的题目队列。
 *
 * Phase 7 把它从 App.jsx 搬到 solve feature 下面。队列本身是 UI 状态，事实来源
 * 是这一次 AI 回复里拆出来的题目清单；换科目、重新上传图片、开始一次新的批量
 * 检查都要整体清空，语义与迁移前一致。
 */

export type QuestionQueueSource = {
  images: Array<Record<string, unknown>>;
  text: string;
  webSearch?: boolean;
};

const EMPTY_SOURCE: QuestionQueueSource = { images: [], text: "" };

export interface QuestionQueue {
  /** null 表示这一轮没有拆出多道题。 */
  pendingQuestions: QueuedQuestion[] | null;
  doneIds: string[];
  /** 用户已经确认要引导的题目；空数组表示还没有做选择。 */
  selectedQuestionIds: string[];
  /** 拆题用的原始图片和文字，选其中一道时按它取图。 */
  source: QuestionQueueSource;
  start: (questions: QueuedQuestion[], source?: QuestionQueueSource) => void;
  setSelectedQuestionIds: (ids: string[]) => void;
  markDone: (id: string) => void;
  reset: () => void;
}

export default function useQuestionQueue(): QuestionQueue {
  const [pendingQuestions, setPendingQuestions] = useState<QueuedQuestion[] | null>(null);
  const [doneIds, setDoneIds] = useState<string[]>([]);
  const [selectedQuestionIds, setSelectedQuestionIdsState] = useState<string[]>([]);
  const [source, setSource] = useState<QuestionQueueSource>(EMPTY_SOURCE);

  return {
    pendingQuestions,
    doneIds,
    selectedQuestionIds,
    source,
    start: (questions, nextSource = EMPTY_SOURCE) => {
      setPendingQuestions(questions);
      setDoneIds([]);
      setSelectedQuestionIdsState([]);
      setSource(nextSource);
    },
    // 选择状态只保存 id，不保存题目副本；队列清单仍是唯一的题目事实来源。
    setSelectedQuestionIds: (ids) => {
      const next = Array.isArray(ids)
        ? [...new Set(ids.filter((id): id is string => typeof id === "string" && id.trim().length > 0))]
        : [];
      setSelectedQuestionIdsState(next);
    },
    // 已经做过的题保留勾号，重复点同一道不会记两次。
    markDone: (id) => setDoneIds((previous) => (previous.includes(id) ? previous : [...previous, id])),
    reset: () => {
      setPendingQuestions(null);
      setDoneIds([]);
      setSelectedQuestionIdsState([]);
      setSource(EMPTY_SOURCE);
    },
  };
}
