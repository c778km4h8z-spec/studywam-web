import { useSyncExternalStore } from "react";
import type { NotebookStudyMode } from "../../shared/notebookStudy.ts";
import {
  EMPTY_TEACHER_TURN,
  phaseForTeacherEvent,
  reduceTeacherTurn,
  withOfferState,
  type TeacherOfferState,
  type TeacherStreamEvent,
  type TeacherTurnView,
} from "./teacherTurn.ts";

/**
 * 回答下方「老师的下一步」按钮的临时状态（docs/TEACHER_TOOLS_PLAN.md D-12）。
 * 只在内存里，按回答编号记；不写进对话文档、不写本地存储、不上云。刷新后按钮消失，
 * 老师的话里仍说清了去哪看。做法与 src/memory/memoryNotices.ts 相同。
 */
const MAX_REMEMBERED_TURNS = 30;
const turns = new Map<string, TeacherTurnView>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(listener => listener());
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

function put(messageId: string, view: TeacherTurnView | undefined) {
  if (!messageId) return;
  if (!view) { if (turns.delete(messageId)) emit(); return; }
  if (turns.get(messageId) === view) return;
  turns.delete(messageId);
  turns.set(messageId, view);
  while (turns.size > MAX_REMEMBERED_TURNS) turns.delete(turns.keys().next().value as string);
  emit();
}

export function recordTeacherEvent(messageId: string, event: TeacherStreamEvent) {
  if (!messageId) return;
  const previous = turns.get(messageId);
  const next = reduceTeacherTurn(previous, event);
  if (next !== previous && next !== EMPTY_TEACHER_TURN) put(messageId, next);
}

export function setTeacherOfferState(messageId: string, state: TeacherOfferState) {
  put(messageId, withOfferState(turns.get(messageId), state));
}

/** Clears a consumed card synchronously so a second click cannot send it again. */
export function takeTeacherChoice(messageId: string, label: string): string | null {
  const view = turns.get(messageId);
  if (!view?.choices?.options.some(option => option.label === label)) return null;
  put(messageId, { ...view, choices: null });
  return label;
}

/** 同一条回答重新生成（重试）前先清掉上一次留下的按钮。 */
export function clearTeacherTurn(messageId: string) {
  put(messageId, undefined);
}

export function getTeacherTurn(messageId: string | undefined): TeacherTurnView | undefined {
  return messageId ? turns.get(messageId) : undefined;
}

export function useTeacherTurn(messageId: string | undefined): TeacherTurnView | undefined {
  const read = () => getTeacherTurn(messageId);
  // 页面只在浏览器里渲染；服务端渲染（测试）读同一份内存状态，不需要另一套快照。
  return useSyncExternalStore(subscribe, read, read);
}

/** 测试用：清空所有状态。 */
export function resetTeacherTurns() {
  turns.clear();
  emit();
}

export type TeacherEventTarget = {
  /** 这一轮回答的编号；为空（识题阶段、没有按钮的页面）时只更新等待区。 */
  messageId: string;
  /** 回答正文开始之前才传：等待区据此换成「正在……」；正文开始后不再回退。 */
  setPhase?: (phase: string) => void;
  /** 书本对话切换学习模式（下一轮生效）；真的切了才返回 true，界面才写「已切到……」。 */
  applyPlacement?: (placement: { notebookId: string; studyMode: NotebookStudyMode }) => boolean;
};

/** 做题、聊天、讲题三个对话 hook 共用的事件入口。 */
export function handleTeacherStreamEvent(event: TeacherStreamEvent, target: TeacherEventTarget) {
  const phase = phaseForTeacherEvent(event);
  if (phase) target.setPhase?.(phase);
  if (event.event === "placement" && !target.applyPlacement?.(event.data)) return;
  recordTeacherEvent(target.messageId, event);
}
