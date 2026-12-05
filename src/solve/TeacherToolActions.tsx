import { useCallback } from "react";
import { useNavigate } from "react-router-dom";
import type { TeacherChoiceAction, TeacherFollowUp } from "../../shared/teacherTools.ts";
import { teacherToolsCopy as copy } from "../copy/teacherTools.ts";
import { teacherChoicesCopy } from "../copy/teacherChoices.ts";
import { notebookStudyCopy } from "../copy/notebookStudy.ts";
import { teacherFollowUpTarget } from "../teacherTools/followUpTarget.ts";
import { hasTeacherActions, type TeacherTurnView } from "../teacherTools/teacherTurn.ts";
import type { TeacherChoicePick } from "../teacherTools/storedChoices.ts";
import { getTeacherTurn, setTeacherOfferState, takeTeacherChoice, useTeacherTurn } from "../teacherTools/teacherTurnStore.ts";
import "./teacherToolActions.css";

/**
 * 回答下方的「老师的下一步」（docs/TEACHER_TOOLS_PLAN.md D-3、D-10 ~ D-12）：
 * 先说明再同意的确认按钮、回答之后的去处按钮，和书本模式已切换的一行提示。
 * 只负责展示和点击；状态在 teacherTurnStore（内存里、不存储），发请求和跳转由调用方给。
 * 不显示工具名，也不显示点数以外的内部字段。
 */
export function TeacherToolActionsView({ view, onAccept, onDismiss, onOpen, onChooseChoice }: {
  view: TeacherTurnView;
  onAccept?: () => void;
  onDismiss?: () => void;
  onOpen?: (item: TeacherFollowUp) => void;
  onChooseChoice?: (label: string, action?: TeacherChoiceAction, index?: number) => void;
}) {
  const offer = view.offer && view.offer.state !== "dismissed" && onAccept ? view.offer : null;
  const locked = offer?.state === "sending";
  return (
    <div className="msc-teacher-actions">
      {offer && (
        <div className="msc-teacher-offer" role="group" aria-label={copy.offerLabel}>
          <button type="button" className="msc-btn msc-btn-primary msc-btn-sm" disabled={locked} onClick={onAccept}>{copy.start}</button>
          <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" disabled={locked} onClick={onDismiss}>{copy.notNow}</button>
          {offer.costPoints > 0 && <span className="msc-teacher-cost">{copy.cost(offer.costPoints)}</span>}
        </div>
      )}
      {view.choices && onChooseChoice && (
        <div className="msc-teacher-follow msc-teacher-choices" role="group" aria-label={teacherChoicesCopy.choicesLabel}>
          {view.choices.question && <p>{view.choices.question}</p>}
          {view.choices.options.map((option, index) => (
            <button key={option.id ?? index} type="button" className="msc-btn msc-btn-secondary msc-btn-sm" {...(option.action ? { "data-choice-action": option.action } : {})} onClick={() => onChooseChoice(option.label, option.action, index)}>{option.label}</button>
          ))}
        </div>
      )}
      {view.followUps.length > 0 && onOpen && (
        <div className="msc-teacher-follow" role="group" aria-label={copy.followUpLabel}>
          {view.followUps.map(item => (
            <button key={`${item.kind}:${item.notebookId ?? ""}`} type="button" className="msc-btn msc-btn-secondary msc-btn-sm" onClick={() => onOpen(item)}>
              {copy.followUp[item.kind]}
            </button>
          ))}
        </div>
      )}
      {view.placement && (
        <p className="msc-teacher-placement" role="status">{copy.modeSwitched(notebookStudyCopy.modes[view.placement.studyMode])}</p>
      )}
    </div>
  );
}

function TeacherToolActionsPanel({ messageId, view, onConsent, onChooseChoice, onStartReview }: {
  messageId: string;
  view: TeacherTurnView;
  onConsent?: (token: string) => void;
  onChooseChoice?: (label: string, action?: TeacherChoiceAction, pick?: TeacherChoicePick) => void;
  onStartReview?: () => void;
}) {
  const navigate = useNavigate();
  const open = useCallback((item: TeacherFollowUp) => {
    if (item.kind === "open_review" && onStartReview) {
      onStartReview();
      return;
    }
    navigate(teacherFollowUpTarget(item));
  }, [navigate, onStartReview]);
  const accept = () => {
    // 读最新状态而不是这次渲染的快照：连点两下也只发一次。
    const offer = getTeacherTurn(messageId)?.offer;
    if (!offer || offer.state !== "open" || !onConsent) return;
    setTeacherOfferState(messageId, "sending");
    onConsent(offer.token);
  };
  // A start_review option is handed on with its action: the page starts the review instead of sending the words (F19 D-5).
  // The pick (which message, which option) lets the page store the choice on the teacher message (F19 R3).
  const choose = (label: string, action?: TeacherChoiceAction, index?: number) => {
    if (!onChooseChoice) return;
    const selected = takeTeacherChoice(messageId, label);
    if (selected !== null) onChooseChoice(selected, action, typeof index === "number" ? { messageId, index } : undefined);
  };
  return <TeacherToolActionsView view={view} onAccept={onConsent ? accept : undefined} onChooseChoice={onChooseChoice ? choose : undefined}
    onDismiss={() => setTeacherOfferState(messageId, "dismissed")} onOpen={open} />;
}

function visibleFollowUps(view: TeacherTurnView, reviewEnabled: boolean): TeacherTurnView {
  if (reviewEnabled) return view;
  return { ...view, followUps: view.followUps.filter(item => item.kind !== "open_review") };
}

/**
 * 挂在最新一条回答下方（和「记忆已更新」同一处）。没有东西可显示时什么都不渲染，
 * 也不碰路由：不在 Router 里渲染的页面和测试不受影响。
 * onConsent 缺省时（如没有发送入口的页面）确认按钮不出现。
 */
export default function TeacherToolActions({ messageId, onConsent, onChooseChoice, onStartReview, reviewEnabled = true }: {
  messageId?: string;
  onConsent?: (token: string) => void;
  onChooseChoice?: (label: string, action?: TeacherChoiceAction, pick?: TeacherChoicePick) => void;
  /** Starts today's review. Without it, the button opens the review page. */
  onStartReview?: () => void;
  /** False when the plan cannot run review: the start-review button is left out. */
  reviewEnabled?: boolean;
}) {
  const stored = useTeacherTurn(messageId);
  const view = stored ? visibleFollowUps(stored, reviewEnabled) : null;
  if (!messageId || !view || !hasTeacherActions(view)) return null;
  const visible = view.followUps.length > 0 || view.placement || (view.offer && view.offer.state !== "dismissed" && onConsent) || (view.choices && onChooseChoice);
  if (!visible) return null;
  return <TeacherToolActionsPanel messageId={messageId} view={view} onConsent={onConsent} onChooseChoice={onChooseChoice} onStartReview={onStartReview} />;
}
