import useHistoryActions from "../../history/useHistoryActions.ts";

import useAppNavigation from "./useAppNavigation.ts";
import { SUBJECTS, DEFAULT_SUBJECT, SCIENCE_SUBJECTS, ALL_TERM } from "../../study/subjects.ts";

import type { GradedEntry, GradedCard, StudyDataRuntime } from "../../study/runtimeTypes.ts";

import { statsFor } from "../../report/wrongBookStats.ts";

import { useMemo } from "react";

import { HISTORY_TYPES, historyTypeForSession } from "../../history.ts";

import { chartColors } from "../../theme.ts";

import useSolveSession from "../../solve/useSolveSession.ts";

import { findLastStoppedSolveSession, type LastStoppedCandidate } from "../../solve/lastStopped.ts";

import { daysUntil } from "../../study/dates.ts";
import useLocalDay from "../../study/useLocalDay.ts";

export type StudyViewModelDeps = {
  entries: StudyDataRuntime["entries"];
  flashcards: StudyDataRuntime["flashcards"];
  notebooks: StudyDataRuntime["notebooks"];
  historySessions: StudyDataRuntime["historySessions"];
  subject: string;
  /** 老师对话开始时用的学科（默认 general；重做 / 继续时是那道题自己的学科）。不受科目筛选影响。 */
  solveStartSubject: string;
  subjectViewAll: boolean;
  chart: ReturnType<typeof chartColors>;
  solve: Pick<ReturnType<typeof useSolveSession>, "conversation" | "activeSubject">;
  handleSubjectChange: (subject: string) => void;
  continueHistorySession: ReturnType<typeof useHistoryActions>["continueHistorySession"];
  setHistoryFocusSessionId: React.Dispatch<React.SetStateAction<string>>;
  handleTabChange: ReturnType<typeof useAppNavigation>["handleTabChange"];
};

export default function useStudyViewModel({
  entries, flashcards, notebooks, historySessions, subject, solveStartSubject, subjectViewAll, chart, solve, handleSubjectChange, continueHistorySession, setHistoryFocusSessionId, handleTabChange
}: StudyViewModelDeps) {
  // 到期 / 未到期按「今天」划分；应用开着过夜后换到新的一天时重新计算（审计 G2）。
  const today = useLocalDay();
  // 只看当前选中科目的错题；错题本、报告两个 tab 默认都基于这份过滤后的数据
  const subjectEntries = useMemo(
    () => entries.filter((entry) => (entry.subject || DEFAULT_SUBJECT) === subject),
    [entries, subject]
  );
  const subjectStats = useMemo(() => statsFor(subjectEntries as GradedEntry[], chart, notebooks), [subjectEntries, chart, notebooks, today]);
  const { activeList, masteredList, dueList, upcomingList, dueCount, weekAdded, struggling } = subjectStats;

  // "全部"视图：错题本页面选中"全部"时，四个列表改用全量数据，不再按科目过滤；
  // dueCount（侧边栏徽标）等其它统计量仍然只看当前科目，不受这个开关影响。
  const allSubjectsStats = useMemo(() => statsFor(entries as GradedEntry[], chart, notebooks), [entries, chart, notebooks, today]);
  const wrongBookViewStats = subjectViewAll ? allSubjectsStats : subjectStats;
  const {
    activeList: wrongBookActiveList,
    masteredList: wrongBookMasteredList,
    dueList: wrongBookDueList,
    upcomingList: wrongBookUpcomingList,
  } = wrongBookViewStats;

  // "科学"汇总：物理+化学+生物合并计分，报告页可以切换看这三科合起来的整体情况
  const scienceSubjectEntries = useMemo(
    () => entries.filter((entry) => SCIENCE_SUBJECTS.includes(entry.subject || DEFAULT_SUBJECT)),
    [entries]
  );
  const scienceStats = useMemo(
    () => statsFor(scienceSubjectEntries as GradedEntry[], chart, notebooks),
    [scienceSubjectEntries, chart, notebooks, today]
  );

  const { masteredCards, dueCards, upcomingCards } = useMemo(() => {
    const active = flashcards.filter((card) => card.status === "active") as GradedCard[];
    return {
      masteredCards: flashcards.filter((card) => card.status === "mastered"),
      dueCards: active
        .filter((card) => daysUntil(card.nextReview) <= 0)
        .sort((left, right) => left.nextReview.localeCompare(right.nextReview)),
      upcomingCards: active
        .filter((card) => daysUntil(card.nextReview) > 0)
        .sort((left, right) => left.nextReview.localeCompare(right.nextReview)),
    };
  }, [flashcards, today]);
  const dueCardCount = dueCards.length;

  // 学习卡片页面显示用：按顶部选中的科目过滤（选"全部"时不过滤），跟错题本保持一致；
  // 上面的 dueCards/dueCardCount 仍是全量，供侧边栏徽标使用，不受这个开关影响。
  const subjectFlashcards = useMemo(
    () => (subjectViewAll ? flashcards : flashcards.filter((card) => card.subject === SUBJECTS[subject]?.label)),
    [flashcards, subject, subjectViewAll]
  );
  const { masteredCards: viewMasteredCards, dueCards: viewDueCards, upcomingCards: viewUpcomingCards } = useMemo(() => {
    const active = subjectFlashcards.filter((card) => card.status === "active") as GradedCard[];
    return {
      masteredCards: subjectFlashcards.filter((card) => card.status === "mastered"),
      dueCards: active
        .filter((card) => daysUntil(card.nextReview) <= 0)
        .sort((left, right) => left.nextReview.localeCompare(right.nextReview)),
      upcomingCards: active
        .filter((card) => daysUntil(card.nextReview) > 0)
        .sort((left, right) => left.nextReview.localeCompare(right.nextReview)),
    };
  }, [subjectFlashcards]);

  // 顶部科目 pill 行："全部"选项只在错题本/学习卡片这两个 tab 出现，
  // 做题、讲题检查等其它 tab 完全不受 subjectViewAll 影响
  const subjectViewAllAvailable = false;
  const subjectPillActiveKey = subjectViewAllAvailable && subjectViewAll ? null : subject;
  const currentSubjectLabel = subjectViewAll ? ALL_TERM : SUBJECTS[subject].label;

  // 做题 tab 当前应该显示/使用哪个科目：对话进行中用锁定的科目，否则用新对话的起始科目
  // （general；主页不再有科目行，不跟着书架 / 历史的科目筛选走）
  const solveSubject = solve.conversation.length > 0 ? solve.activeSubject : solveStartSubject;
  const { subjectSolveHistory, subjectExplainHistory, chatHistory } = useMemo(() => {
    const subjectSessions = historySessions.filter(
      (session) => (session.subject || DEFAULT_SUBJECT) === subject
    );
    return {
      subjectSolveHistory: subjectSessions.filter(
        (session) => historyTypeForSession(session) === HISTORY_TYPES.solve
      ),
      subjectExplainHistory: subjectSessions.filter(
        (session) => historyTypeForSession(session) === HISTORY_TYPES.explain
      ),
      // 聊天不挂靠学科，所以不跟着顶部的学科选择走：无论当前选的是哪一科，
      // 聊天记录都是同一份。按学科过滤会让它在四个科目下凭空消失。
      chatHistory: historySessions.filter(
        (session) => historyTypeForSession(session) === HISTORY_TYPES.chat
      ),
    };
  }, [historySessions, subject]);

  const lastStoppedSession = useMemo(
    () => findLastStoppedSolveSession(historySessions),
    [historySessions],
  );

  const handleLastStoppedAction = (candidate: LastStoppedCandidate) => {
    const session = candidate?.session;
    if (!session) return;
    const sessionSubject = session.subject || DEFAULT_SUBJECT;
    handleSubjectChange(sessionSubject);
    if (candidate.certainty === "resume") {
      void continueHistorySession(session);
      return;
    }
    setHistoryFocusSessionId(session.id);
    handleTabChange("history");
  };

  return { subjectEntries, subjectStats, activeList, masteredList, dueList, upcomingList, dueCount, weekAdded, struggling, wrongBookActiveList, wrongBookMasteredList, wrongBookDueList, wrongBookUpcomingList, scienceSubjectEntries, scienceStats, masteredCards, dueCards, upcomingCards, dueCardCount, viewMasteredCards, viewDueCards, viewUpcomingCards, subjectViewAllAvailable, subjectPillActiveKey, currentSubjectLabel, solveSubject, subjectSolveHistory, subjectExplainHistory, chatHistory, lastStoppedSession, handleLastStoppedAction };
}
