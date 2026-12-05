import {
  generatedQuestionKey,
  type GeneratedQuestion,
} from "../../shared/practiceGeneration.ts";
import { wrongBookCopy } from "../copy/wrongBook.ts";

/**
 * Practice 出题任务的纯数据规则。
 *
 * 单独成一个模块，是为了让"恢复 / 清理 / 是否继续轮询"这些判断可以在没有 DOM、
 * 也不碰 React 和登录态的情况下直接测到。usePracticeController 只负责把它们接到
 * 组件的 state 和网络请求上。
 */

/** 服务端返回的生成题；历史记录里字段可能缺失，所以全部可选。 */
export type PracticeQuestion = Partial<GeneratedQuestion> & {
  /** 由 decorateJobs 补上，保证换题之后 key 仍然指向原来的位置。 */
  __sourceIndex?: number;
};

export type PracticeJob = {
  id: string;
  status: string;
  questions: PracticeQuestion[];
  subject?: string;
  note?: string;
  source_ids?: string[];
  created_at?: string;
};

export type PracticeQuestionRef = {
  jobId: string;
  questionKey: string;
};

/** 出题来源：错题条目里 Practice 真正用到的那几个字段。 */
export type PracticeSourceEntry = {
  id: string;
  problem?: string;
  chapter?: string;
  category?: string;
  imageIds?: string[];
  imageId?: string;
};

export type ReplacePendingEntry = { operationId: string; oldStem: string };

type FeatureError = { message?: string; reason?: string };

function asFeatureError(value: unknown): FeatureError {
  return value && typeof value === "object" ? value as FeatureError : {};
}

export function entryImages(entry: PracticeSourceEntry): string[] {
  if (entry.imageIds?.length) return entry.imageIds;
  return entry.imageId ? [entry.imageId] : [];
}

export function questionStem(question: PracticeQuestion | undefined): string {
  return String(question?.stem || question?.question || "").trim();
}

export function questionKey(
  job: Pick<PracticeJob, "id">,
  question: PracticeQuestion | undefined,
  index: number,
): string {
  return generatedQuestionKey(job.id, question?.__sourceIndex ?? index, question || {});
}

export function decorateJobs(rawJobs: unknown): PracticeJob[] {
  const jobs: PracticeJob[] = Array.isArray(rawJobs) ? rawJobs : [];
  let remaining = 20;
  return jobs
    .map((job) => {
      const rawQuestions = Array.isArray(job?.questions) ? job.questions : [];
      const questions: PracticeQuestion[] = rawQuestions.map((question, index) => ({
        ...(question || {}),
        generatedId: question?.generatedId || `${job.id}:${index}`,
        __sourceIndex: index,
      }));
      if (job?.status === "succeeded") {
        const kept = questions.slice(0, Math.max(0, remaining));
        remaining -= kept.length;
        return { ...job, questions: kept };
      }
      return { ...job, questions };
    })
    .filter((job) => job.status !== "succeeded" || job.questions.length > 0);
}

export function updateJobQuestion(
  jobs: PracticeJob[],
  jobId: string,
  key: string,
  update: Partial<PracticeQuestion>,
): PracticeJob[] {
  return jobs
    .map((job) => ({
      ...job,
      questions: job.id === jobId
        ? job.questions.map((question, index) => (
          questionKey(job, question, index) === key ? { ...question, ...update } : question
        ))
        : job.questions,
    }))
    .filter((job) => job.status !== "succeeded" || job.questions.length > 0);
}

export function removeQuestionRefs(
  jobs: PracticeJob[],
  refs: PracticeQuestionRef[],
): PracticeJob[] {
  const keysByJob = new Map<string, Set<string>>();
  refs.forEach(({ jobId, questionKey: key }) => {
    if (!keysByJob.has(jobId)) keysByJob.set(jobId, new Set());
    keysByJob.get(jobId)?.add(key);
  });
  return jobs
    .map((job) => ({
      ...job,
      questions: keysByJob.has(job.id)
        ? job.questions.filter((question, index) => !keysByJob.get(job.id)?.has(questionKey(job, question, index)))
        : job.questions,
    }))
    .filter((job) => job.status !== "succeeded" || job.questions.length > 0);
}

/**
 * 清理出题记录：只清未加入错题本的题，还是清空整段记录。
 * 两种情况都不动错题本里的独立副本，也不撤销还在跑的任务。
 */
export function applyClearQuestions(jobs: PracticeJob[], onlyUnlinked: boolean): PracticeJob[] {
  return onlyUnlinked
    ? jobs
      .map((job) => ({ ...job, questions: job.questions.filter((question) => Boolean(question.wrongBookEntryId)) }))
      .filter((job) => job.status !== "succeeded" || job.questions.length > 0)
    : jobs.filter((job) => ["queued", "running"].includes(job.status));
}

/**
 * 还需要继续轮询吗？只有队列里还有未完成任务，或者还有换题在等确认时才轮询；
 * 全部结束就停下来，不留一个空转的定时器。
 */
export function shouldKeepPolling(
  jobs: PracticeJob[],
  pending: Record<string, ReplacePendingEntry>,
): boolean {
  return jobs.some((job) => ["queued", "running"].includes(job.status))
    || Object.keys(pending).length > 0;
}

/**
 * 回到 /wrong-book 时按服务端状态重建"正在换题"的集合。
 *
 * 三种情况要丢掉本地的 pending：题目已经不在了、题面已经换过了（说明换题已生效）、
 * 服务端说这次换题失败（此时把不扣量的说明带回给调用方）。
 */
export function reconcileReplacePending(
  pending: Record<string, ReplacePendingEntry>,
  jobs: PracticeJob[],
  replacements: Array<{ id: string; status?: string; note?: string }> | null,
): { pending: Record<string, ReplacePendingEntry>; failedNote: string } {
  const questionByKey = new Map<string, PracticeQuestion>(
    jobs.flatMap((job) => job.questions.map((question, index) => (
      [questionKey(job, question, index), question] as [string, PracticeQuestion]
    ))),
  );
  const replacementById = replacements
    ? new Map(replacements.map((replacement) => [replacement.id, replacement]))
    : null;
  const next: Record<string, ReplacePendingEntry> = {};
  let failedNote = "";
  Object.entries(pending).forEach(([key, entry]) => {
    const found = questionByKey.get(key);
    const replacement = replacementById?.get(entry.operationId);
    if (!found || questionStem(found) !== entry.oldStem) return;
    if (replacement?.status === "failed") {
      failedNote = replacement.note || wrongBookCopy.replaceFailed;
      return;
    }
    next[key] = entry;
  });
  return { pending: next, failedNote };
}
