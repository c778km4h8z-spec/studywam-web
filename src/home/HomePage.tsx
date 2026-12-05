import { lazy, Suspense, type ComponentProps } from "react";
import { useOptionalAuth } from "../auth/AuthContext.tsx";
import SolveRoute from "../solve/SolveRoute.tsx";
import { shellCopy } from "../copy/shell.ts";
import { teacherPreview } from "./teacherPreview.ts";
import { teacherThreadSegments } from "../teacherThread/threadSegments.ts";
import type { TeacherThreadSource } from "../teacherThread/useTeacherThread.ts";
import "./home.css";

// The conversation list and the teammates behind it load after the first paint; the teacher conversation does not wait for them.
const TeammatesWorkspace = lazy(() => import("../teammates/TeammatesPage.tsx").then(module => ({ default: module.TeammatesWorkspace })));

type SolveProps = ComponentProps<typeof SolveRoute>;

/**
 * Home (F20 H1, docs/HOME_TEACHER_PLAN.md): a conversation list whose first row is the teacher, and the open conversation beside it.
 * The teacher conversation is the existing SolveRoute with the props App already builds for it; the rest of the list is the
 * teammates page. Signed out (or while the list loads) the teacher conversation stands alone.
 */
export default function HomePage({ solve: solveProps, onTeacherVisibleChange }: { solve: SolveProps; onTeacherVisibleChange?: (visible: boolean) => void }) {
  const ownerId = useOptionalAuth()?.user?.id || "";
  // 打开 App 时静默接上的那一段（teacherThread/useTeacherResume）：它不是学生刚刚“打开了一段对话”，
  // 所以不算进行中、也不换 sessionKey，手机上停在对话列表的人不会被顶进老师窗格（S3）。
  const { silentResumeSessionId, ...solve } = solveProps as SolveProps & { silentResumeSessionId?: string };
  const conversation = solve.conversation;
  const silent = Boolean(silentResumeSessionId) && solve.sessionId === silentResumeSessionId;
  // A session or a review round in progress: phones open it straight away instead of the list. Starting a review round also
  // brings the teacher back to the front when another conversation is selected.
  const reviewActive = Boolean((solve.reviewChat as { view?: { active?: boolean } } | undefined)?.view?.active);
  const inProgress = (Array.isArray(conversation) && conversation.length > 0 && !silent) || reviewActive;
  const emptyCurrent = !Array.isArray(conversation) || conversation.length === 0;
  const threadSource = solve.teacherThread as TeacherThreadSource | undefined;
  const previousSegment = emptyCurrent && threadSource?.sessions
    ? teacherThreadSegments(threadSource.sessions, typeof solve.sessionId === "string" ? solve.sessionId : "").at(-1)?.messages
    : undefined;
  const teacher = <SolveRoute {...solve} />;
  if (!ownerId) return <div className="msc-home-solo">{teacher}</div>;
  return <Suspense fallback={<div className="msc-home-solo">{teacher}</div>}>
    <TeammatesWorkspace key={ownerId} ownerId={ownerId} home={{
      pane: teacher,
      title: shellCopy.routes.solve,
      preview: teacherPreview(conversation, Boolean(solve.aiBusy), previousSegment),
      dueCount: Math.max(0, Math.floor(Number(solve.reviewDueCount) || 0)),
      startOpen: inProgress,
      reviewActive,
      sessionKey: typeof solve.sessionId === "string" && !silent ? solve.sessionId : "",
      onTeacherVisibleChange,
    }} />
  </Suspense>;
}
