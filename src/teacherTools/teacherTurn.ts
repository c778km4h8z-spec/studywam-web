import {
  TEACHER_TOOL_KINDS,
  TEACHER_FOLLOW_UP_MAX,
  type TeacherFollowUp,
  type TeacherChoices,
  type TeacherOfferAction,
  type TeacherToolKind,
} from "../../shared/teacherTools.ts";
import type { StudyStreamEventData } from "../../shared/studyStreamEvents.ts";
import type { NotebookStudyMode } from "../../shared/notebookStudy.ts";

/**
 * 老师工具在「这一轮」里留给界面的状态（docs/TEACHER_TOOLS_PLAN.md §3.2、D-10 ~ D-12）。
 * 纯逻辑：事件怎么折成界面状态、等待区的 phase 怎么取。
 * 这些都是本轮流式事件，不写本地存储、不进云端、不存进对话记录。
 */

/** 对话 hook 从读流层收到的四种事件（形状与 shared/studyStreamEvents.ts 一致）。 */
export type TeacherStreamEvent =
  | { event: "teacherTool"; data: StudyStreamEventData["teacherTool"] }
  | { event: "offer"; data: StudyStreamEventData["offer"] }
  | { event: "followUp"; data: StudyStreamEventData["followUp"] }
  | { event: "placement"; data: StudyStreamEventData["placement"] }
  | { event: "choices"; data: StudyStreamEventData["choices"] };

export type TeacherOfferState = "open" | "sending" | "dismissed";

export type TeacherTurnView = {
  /** 等学生点「好，开始」的确认请求；点过或收起后不再可点。 */
  offer: { token: string; action: TeacherOfferAction; costPoints: number; state: TeacherOfferState } | null;
  choices: TeacherChoices | null;
  /** 回答结束后给学生的后续去处，一轮内合并去重。 */
  followUps: TeacherFollowUp[];
  /** 已经切换的书本学习模式（下一轮生效）。 */
  placement: { notebookId: string; studyMode: NotebookStudyMode } | null;
};

export const EMPTY_TEACHER_TURN: TeacherTurnView = Object.freeze({ offer: null, choices: null, followUps: [], placement: null });

/** 后续按钮最多显示几个；老师一轮不会真有这么多。 */
export const MAX_TEACHER_FOLLOW_UPS = TEACHER_FOLLOW_UP_MAX;

const PHASE_PREFIX = "teacherTool:";

/** 等待区的 phase：每种 kind 一个，像 recalling 一样不等首句延迟。 */
export function teacherToolPhase(kind: TeacherToolKind): string {
  return `${PHASE_PREFIX}${kind}`;
}

export function teacherToolKindOfPhase(phase: unknown): TeacherToolKind | null {
  if (typeof phase !== "string" || !phase.startsWith(PHASE_PREFIX)) return null;
  const kind = phase.slice(PHASE_PREFIX.length);
  return TEACHER_TOOL_KINDS.find(candidate => candidate === kind) ?? null;
}

/** 这个事件会让等待区换成什么 phase；null 表示不动。工具做完或失败后回到「继续思考」。 */
export function phaseForTeacherEvent(event: TeacherStreamEvent): string | null {
  if (event.event !== "teacherTool") return null;
  return event.data.status === "running" ? teacherToolPhase(event.data.kind) : "reasoning";
}

const sameFollowUp = (a: TeacherFollowUp, b: TeacherFollowUp) => a.kind === b.kind && (a.notebookId ?? "") === (b.notebookId ?? "");

/** 把一个事件折进这一轮的界面状态；返回新对象，不改入参。 */
export function reduceTeacherTurn(view: TeacherTurnView | undefined, event: TeacherStreamEvent): TeacherTurnView {
  const current = view ?? EMPTY_TEACHER_TURN;
  switch (event.event) {
    case "offer":
      return { ...current, offer: { ...event.data, state: "open" } };
    case "choices":
      return { ...current, choices: event.data };
    case "followUp": {
      const followUps = [...current.followUps];
      for (const item of event.data.items) {
        if (followUps.length >= MAX_TEACHER_FOLLOW_UPS) break;
        if (!followUps.some(existing => sameFollowUp(existing, item))) followUps.push(item);
      }
      return followUps.length === current.followUps.length ? current : { ...current, followUps };
    }
    case "placement":
      return { ...current, placement: { ...event.data } };
    default:
      return current;
  }
}

export function withOfferState(view: TeacherTurnView | undefined, state: TeacherOfferState): TeacherTurnView | undefined {
  if (!view?.offer || view.offer.state === state) return view;
  return { ...view, offer: { ...view.offer, state } };
}

/** 有没有东西要显示在回答下方。 */
export function hasTeacherActions(view: TeacherTurnView | undefined): boolean {
  if (!view) return false;
  return Boolean(view.choices || (view.offer && view.offer.state !== "dismissed") || view.followUps.length || view.placement);
}
