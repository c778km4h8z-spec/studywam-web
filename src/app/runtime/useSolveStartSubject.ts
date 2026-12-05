import { useState } from "react";

import { DEFAULT_SOLVE_SUBJECT } from "../../study/subjects.ts";

/**
 * 老师对话（主页）开始时用的学科（F21 K3a）。
 *
 * 学生不再选学科：新对话一律以 DEFAULT_SOLVE_SUBJECT（general）开始，由老师在第一轮判断并写回。
 * 只有从错题重做、继续历史会话时，useSolveSession 会通过 handleSubjectChange 报上那道题自己的
 * 学科——这时用它，对话入口（activeEntryId）清空后回到 general。
 *
 * App 自己的 `subject` 状态与此无关：它留给书架、历史、报告、讲题做科目筛选。
 */
export default function useSolveStartSubject(handleSubjectChange: (subject: string) => void) {
  const [entrySubject, setEntrySubject] = useState<string | null>(null);
  return {
    solveStartSubject: entrySubject ?? DEFAULT_SOLVE_SUBJECT,
    /** 传给 useSolveSession 的 handleSubjectChange：记下那道题的学科，同时照旧更新 App 的科目筛选。 */
    handleSolveSubjectChange: (key: string) => {
      setEntrySubject(key);
      handleSubjectChange(key);
    },
    /** 每次渲染里、拿到 solve.activeEntryId 之后调用：入口清空就回到 general（渲染期间更新，不产生多余的一帧）。 */
    syncSolveEntry: (activeEntryId: string | null | undefined) => {
      if (!activeEntryId && entrySubject !== null) setEntrySubject(null);
    },
  };
}
