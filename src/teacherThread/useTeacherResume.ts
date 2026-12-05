import { useEffect, useRef, useState } from "react";
import type { HistorySession } from "../history.ts";
import { resumableTeacherSegment, type ThreadSession } from "./threadSegments.ts";

export type TeacherResumeDeps = {
  ownerId: string;
  /** 账号历史已载入（useHistoryStore 的 historyReady）。 */
  historyReady: boolean;
  /** 当前是主页（路由 solve）。 */
  onHome: boolean;
  sessions: readonly HistorySession[];
  /** 老师当前会话 id（没有时为空）。 */
  solveSessionId: string;
  /** 老师当前对话为空。 */
  conversationEmpty: boolean;
  /** 错题重做进行中。 */
  redoActive: boolean;
  reviewRunning: boolean;
  reviewPaused: boolean;
  continuingHistoryId: string;
  chatInput: string;
  /** 静默接上：不切页、不弹错误；真正套用前用 stillValid 复查用户有没有已经开始别的事。返回是否接上。 */
  resume: (session: ThreadSession, options: { silent: true; stillValid: () => boolean }) => Promise<boolean>;
  now?: () => Date;
};

const isIdle = (d: TeacherResumeDeps) => d.conversationEmpty && !d.redoActive && !d.reviewRunning && !d.reviewPaused
  && !d.continuingHistoryId && !d.chatInput.trim();

/**
 * 打开 App 接着今天的老师对话（计划 T4）。每个账号只做一次；条件见 resumableTeacherSegment。
 * 返回 silentSessionId：被静默接上的那一段的 id，HomePage 据此不把手机上的用户从对话列表顶进老师窗格（S3）。
 */
export default function useTeacherResume(deps: TeacherResumeDeps): { silentSessionId: string } {
  const { ownerId, historyReady, onHome, solveSessionId } = deps;
  const [marker, setMarker] = useState({ ownerId, sessionId: "" });
  const doneOwnerRef = useRef("");
  const seenRef = useRef(false);
  const depsRef = useRef(deps);
  depsRef.current = deps;
  // 换账号：标记按账号保存，新账号看不到旧标记。
  const silentSessionId = marker.ownerId === ownerId ? marker.sessionId : "";

  // 标记只管这一次恢复：老师窗格换成别的会话后清掉，之后打开别的对话照常把老师窗格带到前台。
  useEffect(() => {
    if (!silentSessionId) { seenRef.current = false; return; }
    if (solveSessionId === silentSessionId) seenRef.current = true;
    else if (seenRef.current) { seenRef.current = false; setMarker({ ownerId, sessionId: "" }); }
  }, [silentSessionId, solveSessionId, ownerId]);

  const ready = Boolean(ownerId) && historyReady && onHome;
  useEffect(() => {
    if (!ready || doneOwnerRef.current === ownerId) return;
    // 条件第一次齐了就算“做过这一次”：之后用户自己点了「换个话题」也不会再被自动接上。
    doneOwnerRef.current = ownerId;
    const current = depsRef.current;
    if (!isIdle(current)) return;
    const target = resumableTeacherSegment(current.sessions, current.now?.());
    if (!target) return;
    const stillValid = () => {
      const latest = depsRef.current;
      return latest.ownerId === ownerId && isIdle(latest);
    };
    // 标记要早于对话被套用：套用时 solveSessionId 一变，HomePage 就已经知道这是静默接上。
    setMarker({ ownerId, sessionId: target.id });
    void Promise.resolve(current.resume(target, { silent: true, stillValid })).catch(() => false).then((applied) => {
      if (!applied) setMarker((value) => value.ownerId === ownerId && value.sessionId === target.id ? { ownerId, sessionId: "" } : value);
    });
  }, [ready, ownerId]);

  return { silentSessionId };
}
