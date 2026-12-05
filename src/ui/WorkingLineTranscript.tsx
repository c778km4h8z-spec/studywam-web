import SearchSources from "../search/SearchSources.tsx";
import DiagramText from "./DiagramText.tsx";
import FoldableMessage from "./FoldableMessage.tsx";
import { MESSAGE_FOLD_HUGE } from "../../shared/messageFold.ts";
import { ReplyQuoteBody } from "../replyQuote/ReplyQuote.tsx";
import { studentDiagramText } from "../../shared/diagramMessage.ts";
/**
 * Working Line 转录渲染器（V2 Phase 2）
 *
 * 契约：docs/studywam-v2/PRODUCT_CONTRACT.md §A / §C / §D
 * 视觉：docs/studywam-v2/DESIGN_SYSTEM.md §1（三项装置）、§4（节点）、§5.4（轮布局）
 *
 * 结构：一条 1px 脊线贯穿整个思考面，turn 挂在线上；meta 住在线左侧的 margin；
 * AI 用 serif 提问，学生的回答放在 vellum 块里。
 *
 * 复用而非新造：ImageViewer（图片全屏）、MathText（公式）、ConversationScroll
 * （外层滚动容器与"回到最新"）。本组件只负责转录本身。
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { turnRowPropsEqual } from "./turnRowEquality.ts";
import MotionRow from "./MotionRow.tsx";
import usePresence, { useReducedMotion } from "./usePresence.ts";
import BounceDots from "./BounceDots.tsx";
import useBounceMotion, { type UseBounceMotionContext } from "./useBounceMotion.ts";
import type { StatusPool } from "./statusPhrases.ts";
import {
  CONVERSATION_ANCHOR_ATTRIBUTE,
  CONVERSATION_REPLY_START_ATTRIBUTE,
  captureConversationAnchor,
  restoreConversationScrollTop,
  type ConversationAnchor,
} from "./conversationScroll.ts";
import ImageViewer from "./ImageViewer.tsx";
import {
  applyFailureState,
  collapsedPreview,
  groupTurns,
  transcriptSessionKey,
  turnsFromMessages,
  verbatimPrefix,
  EXPANDED_RECENT_TURNS,
  type TranscriptMessage,
  type TranscriptMode,
  type Turn,
} from "./workingLineModel.ts";
import { isImageOnlyPlaceholderText } from "./messageText.ts";
import { conversationCopy as cc } from "../copy/conversation.ts";
import { memoryCopy } from "../copy/memory.ts";
import type { EditNodeAnnotation } from "../study/nodeAnnotation.ts";
import ExplainCheckedMessage from "../explain/ExplainCheckedMessage.tsx";
import { explainCheckView } from "../teacherTools/explainOnMessage.ts";
import MarkedSheet from "../annotation/MarkedSheet.tsx";
import MarkedReplyBody, { isFenceHeadPrefix } from "../annotation/MarkedReplyBody.tsx";
import { buildMarksIndex, hasMarksFence, messageKey, type ReplyMarks } from "../annotation/transcriptMarks.ts";
import { ANNOTATION_MARKS_ENABLED } from "../annotation/annotationFeature.ts";
import { parseLearnerAction } from "../../shared/annotationMarks.ts";
import { annotationMarksCopy as markCopy } from "../copy/annotationMarks.ts";

export type MathTextComponent = (props: { text: string }) => ReactNode;

/**
 * 图片渲染的可注入点。
 *
 * 实时会话的图片是 data URL（`message.imageUrls`），直接铺缩略图即可；
 * 历史记录只存了 `imageIds`，要异步去 IndexedDB 读 blob。两种取图方式差太多，
 * 所以由调用方决定怎么渲染，转录本身不假设图片一定已经加载好。
 */
export type TranscriptImageRenderer = (
  message: TranscriptMessage,
  label: string,
) => ReactNode;

export type WorkingLineTranscriptProps = {
  /** 原始消息数组；形状容错，缺字段不会崩。 */
  messages: unknown;
  studentMessageAccessory?: (message: TranscriptMessage) => ReactNode;
  /** Drawn under an assistant message's text, e.g. the review buttons under an item the page put in the conversation (F19 R2). */
  assistantMessageAccessory?: (message: TranscriptMessage) => ReactNode;
  onRedrawDiagram?:()=>void;
  /** D1-4：点开批改后的「订正 / 我不同意 / 这处为什么」作为学生消息发出（不传就只能看、不能发）。 */
  onMarkAction?: (text: string) => void;
  /** Student source shown outside this transcript, such as the initial Explain submission. */
  initialStudentText?: string;
  focusTurn?: { id: string; request: number };
  /** 这一轮请求失败了（网络 / provider / 生成 / 内部错误）。 */
  failed?: boolean;
  /**
   * 失败的那一轮是否已退还额度（契约 §L / Phase 3：断点要携带退款说明）。
   */
  refunded?: boolean;
  /**
   * 「轮到学生了」的等待短语（V2：正在等你 · 不着急 / 夜深了 · 慢慢来）。
   *
   * 它属于**轮内**：写在 AI 那句提问的正下方（V2 画面就是这么排的），
   * 而且**立刻显示** —— 学生看不到任何反馈时会以为没发出去。
   * 「轮到 AI」时的处理状态不归这里管，那是请求状态，留在页面层。
   */
  awaitingLabel?: ReactNode;
  /**
   * 挂在最后一轮等待短语正右侧的附加内容（如学习记忆的「记忆已更新 · 管理记忆」）。
   * 最后一轮没有等待短语时，单独占一行写在同一位置，保证与回答正文对齐。
   */
  lastTurnAccessory?: ReactNode;
  MathText: MathTextComponent;
  /** 最近多少轮保持展开，其余折叠。 */
  expandedRecent?: number;
  /**
   * 自定义图片渲染。不传就用默认的 data URL 缩略图；
   * 历史记录传自己的（按 imageId 异步取图）。
   */
  renderImages?: TranscriptImageRenderer;
  /**
   * 这条会话的稳定标识（会话 id / 历史记录 id）。
   *
   * 换会话时用它重置折叠区。**优先于**按首条消息推断：两次提交同一句话、
   * 或首条是纯图片（正文为空）时，首条推断会碰撞。旧数据没有 id 时留空即可，
   * 由 transcriptSessionKey 兜底。
   */
  sessionId?: string;
  /**
   * 会话的配对方向，必填语义见 workingLineModel 的 TranscriptMode：
   * solve = 学生先提交题目、AI 提问；chat = 学生说话、AI 回复。
   * 两者消息顺序相同，所以这里**必须**由调用方声明，不能猜。
   */
  mode?: TranscriptMode;
  className?: string;
  /**
   * "轮到 AI"时显示的处理状态（正在思考/正在识别题目目录…）。
   *
   * 渲染成这条脊线上的最后一行，跟其他轮次共用同一个 `.msc-line-list`，
   * 节点列/正文列的对齐因此是天生一致的 —— 不需要在组件外面另起一个
   * 元素、再猜一遍缩进量去对齐（那样量出来的缩进会跟真实布局脱节）。
   * 传 falsy 值（比如 `aiBusy && <StatusPhrase .../>` 里 aiBusy 为假）
   * 就不渲染这一行。
   */
  pendingIndicator?: ReactNode;
  pendingPool?: StatusPool;
  pendingPhase?: string;
  pendingContext?: UseBounceMotionContext;
  onEditNodeAnnotation?: EditNodeAnnotation;
  /** The teacher is answering: keep the last reply live and lock annotation edits. */
  aiBusy?: boolean;
  /** 本次会话里每条回答想了几秒（只在内存里）；有记录的回答上方写「思考了 N 秒」。 */
  thinkingSecondsById?: Record<string, number>;
};

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** 折叠区一次最多展开多少轮，避免一次点开几百轮把页面撑爆。 */
const COLLAPSED_PAGE_SIZE = 20;

function MessageImages({
  message,
  label,
  renderImages,
}: {
  message: TranscriptMessage;
  label: string;
  renderImages?: TranscriptImageRenderer;
}) {
  if (renderImages) return <>{renderImages(message, label)}</>;
  if (!message.imageUrls.length) return null;
  return (
    <div className="msc-line-images" aria-label={cc.imagesCount(label, message.imageUrls.length)}>
      {message.imageUrls.map((url, index) => (
        <ImageViewer
          key={`${url.slice(-20)}-${index}`}
          src={url}
          alt={`${label} ${index + 1}`}
          label={`${label} ${index + 1}`}
          className="msc-line-image-viewer"
        />
      ))}
    </div>
  );
}

/** 摘要行、读屏标签里预览学生的话：订正 / 不同意消息显示成说明，不念出 [[fix:N]] 这样的标记（D1-4）。 */
function studentPreviewText(text: string | undefined): string {
  const action = parseLearnerAction(text);
  if (!action) return text ?? "";
  const label = action.kind === "fix" ? markCopy.fixMessage(action.id) : markCopy.disputeMessage(action.id);
  return action.body ? `${label} ${action.body}` : label;
}

function shouldRenderMessageText(
  message: TranscriptMessage,
  renderImages?: TranscriptImageRenderer,
): boolean {
  // 不传自定义 renderer 时，只有 data URL 真正能渲染出图；历史记录则只有
  // 传了 renderer 且有 imageIds 才能确认这条消息有图片来源。没有来源时保留
  // 占位文字，避免旧记录退化成完全空白。
  const hasImageSource = message.imageUrls.length > 0
    || Boolean(renderImages && (message.imageIds?.length ?? 0) > 0);
  return !(hasImageSource && isImageOnlyPlaceholderText(message.text));
}

/**
 * 一轮展开后的完整内容。
 *
 * 只认 `turn.student` / `turn.assistant` 两个明确角色，不再用 question/answer
 * ——那两个词在两种模式里指向相反的角色，照名字取用就会把 AI 的话放进
 * "学生的话"的容器里（这是真实出现过的缺陷）。
 *
 * 三种形态分开渲染：
 *   - 学生先开口（opener）：做题页是题目，聊天页是学生说的第一句
 *   - AI 的话：做题页是 serif 提问，聊天页是页面上的 sans 回复
 *   - 学生的话：vellum 块，长原话可展开，源消息始终完整保留
 */
const TurnBody = memo(function TurnBody({
  turn,
  MathText,
  mode,
  renderImages,
  studentMessageAccessory,
  assistantMessageAccessory,
  thoughtSeconds,
  animate = false,
  studentText,
  onRedrawDiagram,
  replyStart = false,
  assistantLive = false,
  replyMarks,
  sheetMarks,
  onMarkAction,
}: {
  turn: Turn;
  MathText: MathTextComponent;
  mode: TranscriptMode;
  renderImages?: TranscriptImageRenderer;
  studentMessageAccessory?: (message: TranscriptMessage) => ReactNode;
  assistantMessageAccessory?: (message: TranscriptMessage) => ReactNode;
  thoughtSeconds?: number;
  animate?: boolean;
  studentText?:string;
  onRedrawDiagram?:()=>void;
  /** 最后一轮里老师刚开始的回复：自动滚动对齐它的开头（编号和第一行）。 */
  replyStart?: boolean;
  assistantLive?: boolean;
  /** D1-3：这条老师回复的批改（在整段对话上算好，按这一轮取出传进来）。 */
  replyMarks?: ReplyMarks;
  /** D1-3：这条学生消息被批改的作业纸数据。 */
  sheetMarks?: ReplyMarks;
  /** D1-4：点开批改后的「订正 / 我不同意 / 这处为什么」作为学生消息发出。 */
  onMarkAction?: (text: string) => void;
}) {
  const chat = mode === "chat";
  const explain = mode === "explain";
  const studentClass = chat ? "msc-line-answer is-chat" : "msc-line-answer";
  const studentImageLabel = chat ? cc.chatStudentImages : cc.answerImages;
  // 老师检查过的学生消息：批注画在文字上（做题页、聊天页；讲题页自己有批注面板）。
  const checked = explain || !turn.student ? null : explainCheckView(turn.student);
  // 讲题的 AI 那侧是"批改结果"，不是苏格拉底式提问，所以走独立样式
  const assistantClass = chat ? "msc-line-reply" : explain ? "msc-line-feedback" : "msc-line-question";
  const assistantImageLabel = chat
    ? cc.aiReplyImages
    : explain
      ? cc.feedbackImages
      : cc.aiQuestionImages;

  const assistantBlock = turn.assistant && (
        <div data-study-message-id={turn.assistant.id} {...(replyStart ? { [CONVERSATION_REPLY_START_ATTRIBUTE]: "" } : {})} data-speaker={turn.opener ? undefined : "teacher"} data-system-event={turn.assistant.review && turn.assistant.review.kind !== "card" && turn.assistant.review.kind !== "wrong" ? "" : undefined} className={[turn.opener ? (chat ? "msc-line-chat-ask" : "msc-line-problem") : assistantClass, animate && (turn.assistant.text.trim() || turn.assistant.hasInlineDiagram) ? "msc-answer-enter" : ""].filter(Boolean).join(" ")}>
          {!turn.opener && thoughtSeconds ? <p className="msc-line-thought">{cc.thoughtFor(thoughtSeconds)}</p> : null}
          {turn.assistant.memoryRecall?.length ? <p className="msc-line-recall">{memoryCopy.recalled(turn.assistant.memoryRecall)}</p> : null}
          <MessageImages
            message={turn.assistant}
            label={turn.opener && !chat ? cc.problemImages : assistantImageLabel}
            renderImages={renderImages}
          />
          {shouldRenderMessageText(turn.assistant, renderImages) && (
            <ReplyQuoteBody messageId={turn.assistant.id || ""}>
            {hasMarksFence(turn.assistant.text) || isFenceHeadPrefix(turn.assistant.text) ? (
              // 带批改的回复：去掉批改代码块和段首编号标记；开关打开时每段配编号，与纸上那一处联动。
              <MarkedReplyBody text={turn.assistant.text} entry={replyMarks}
                enabled={ANNOTATION_MARKS_ENABLED} replyKey={messageKey(turn.assistant)} onSend={onMarkAction}
                renderText={text => <DiagramText text={text} diagrams={turn.assistant!.diagrams} streaming={turn.assistant!.generationStatus!=="incomplete"} studentText={studentText} onRedraw={onRedrawDiagram} renderText={part=><MathText text={part}/>}/>} />
            ) : (
            <FoldableMessage text={turn.assistant.text} limit={MESSAGE_FOLD_HUGE} live={assistantLive}
              renderText={text => <DiagramText text={text} diagrams={turn.assistant!.diagrams} streaming={turn.assistant!.generationStatus!=="incomplete"} studentText={studentText} onRedraw={onRedrawDiagram} renderText={part=><MathText text={part}/>}/>} />
            )}
            </ReplyQuoteBody>
          )}
          <SearchSources
            status={turn.assistant.searchStatus === "searching" && !turn.assistant.text.trim() && !turn.assistant.hasInlineDiagram
              ? undefined : turn.assistant.searchStatus} />
          {(turn.assistant.generationStatus === "incomplete" || assistantLive) && (
            <div className={cc.replyIncompleteSlotClass} aria-hidden={turn.assistant.generationStatus !== "incomplete" || undefined}>
              {turn.assistant.generationStatus === "incomplete" && (
                <p className="msc-line-break-note" role="status">{cc.replyIncomplete}</p>
              )}
            </div>
          )}
          {assistantMessageAccessory?.(turn.assistant)}
        </div>
      );
  // D1-3：被老师批改过的学生消息画成作业纸（开关打开时）；没被批改的消息保持原样。
  const sheet = ANNOTATION_MARKS_ENABLED && turn.student && !checked ? sheetMarks : undefined;
  // D1-4：学生的「订正第 N 处 / 不同意第 N 处」消息（开头带 [[fix:N]] / [[dispute:N]]）显示成一行带编号的说明，不露出标记。
  const learnerAction = turn.student ? parseLearnerAction(turn.student.text) : null;
  const studentBlock = turn.student && (
        <div className={[turn.opener ? (chat ? "msc-line-chat-ask" : "msc-line-problem") : studentClass, animate ? "msc-student-enter" : ""].filter(Boolean).join(" ")}>
          <MessageImages
            message={turn.student}
            label={turn.opener && !chat ? cc.problemImages : studentImageLabel}
            renderImages={renderImages}
          />
          {studentMessageAccessory?.(turn.student)}
          {/* 只折叠展示；附件、原始文字及批注数据都留在原消息上。 */}
          {shouldRenderMessageText(turn.student, renderImages) && (learnerAction ? (
            <p className="msc-learner-action">
              <span className={`msc-mark-dot ${learnerAction.kind === "fix" ? "is-zhu" : "is-muted"}`} aria-hidden="true">{learnerAction.id}</span>
              <span className="msc-learner-action-label">{learnerAction.kind === "fix" ? markCopy.fixMessage(learnerAction.id) : markCopy.disputeMessage(learnerAction.id)}</span>
              {learnerAction.body && <span className="msc-learner-action-body"><MathText text={learnerAction.body} /></span>}
            </p>
          ) : sheet ? (
            <MarkedSheet text={sheet.studentText} entry={sheet} onSend={onMarkAction} />
          ) : (
            <FoldableMessage text={turn.student.text} renderText={text => <MathText text={text} />}
              renderFull={checked ? () => <ExplainCheckedMessage view={checked} MathText={MathText} /> : undefined} />
          ))}
        </div>
      );
  // 聊天按说话先后排：学生在上，老师的回复在下；做题和讲题是老师的提问 / 反馈在前，学生的回答在后。
  return (
    <>
      {chat ? studentBlock : assistantBlock}
      {chat ? assistantBlock : studentBlock}
    </>
  );
}, turnRowPropsEqual);

/**
 * 主线上的一轮（脊线上的一个 <li>）。memo 过：流式出字时只有正在出字的那一轮
 * 的 props 会变，历史轮次不再重渲染。回调类 prop 由外层换成稳定函数。
 */
const TurnItem = memo(function TurnItem({
  turn,
  sessionKey,
  isOpener,
  isOpen,
  chat,
  mode,
  assistantLive,
  replyStart,
  animate,
  studentText,
  MathText,
  renderImages,
  studentMessageAccessory,
  assistantMessageAccessory,
  thoughtSeconds,
  replyMarks,
  sheetMarks,
  onRedrawDiagram,
  onMarkAction,
  onEditNodeAnnotation,
  aiBusy,
  awaitingLabel,
  accessory,
  refunded,
}: {
  turn: Turn;
  sessionKey: string;
  isOpener: boolean;
  isOpen: boolean;
  chat: boolean;
  mode: TranscriptMode;
  assistantLive: boolean;
  replyStart: boolean;
  animate: boolean;
  studentText: string;
  MathText: MathTextComponent;
  renderImages?: TranscriptImageRenderer;
  studentMessageAccessory?: (message: TranscriptMessage) => ReactNode;
  assistantMessageAccessory?: (message: TranscriptMessage) => ReactNode;
  thoughtSeconds?: number;
  replyMarks?: ReplyMarks;
  sheetMarks?: ReplyMarks;
  onRedrawDiagram?: () => void;
  onMarkAction?: (text: string) => void;
  onEditNodeAnnotation?: EditNodeAnnotation;
  aiBusy: boolean;
  /** 只在这一轮确实要显示「正在等你」时传入，否则为 null。 */
  awaitingLabel: ReactNode;
  accessory: ReactNode;
  refunded: boolean;
}) {
  return (
    <li
      {...{ [CONVERSATION_ANCHOR_ATTRIBUTE]: turn.id }}
      className={`msc-line-item${isOpener ? " is-opener" : ""}${isOpen ? " is-open" : ""}`}
    >
      <div className="msc-line-body">
        <TurnBody key={`${sessionKey}:${turn.id}`} assistantLive={assistantLive} replyStart={replyStart} studentText={studentText} onRedrawDiagram={onRedrawDiagram} turn={turn} animate={animate} MathText={MathText} mode={mode} renderImages={renderImages} studentMessageAccessory={studentMessageAccessory} assistantMessageAccessory={assistantMessageAccessory} thoughtSeconds={thoughtSeconds} replyMarks={replyMarks} sheetMarks={sheetMarks} onMarkAction={onMarkAction} />
        {/*
          轮到学生：把等待短语写在 AI 那句提问正下方（V2 的排法）。
          立刻显示，不做延迟 —— 这里没有任何"我们正在处理"的暗示。
        */}
        {(awaitingLabel || accessory) && (
          <div className="msc-line-awaiting-row">
            {awaitingLabel && <p className="msc-line-awaiting">{awaitingLabel}</p>}
            {accessory}
          </div>
        )}
        {turn.state === "break" && (
          <p className="msc-line-break-note">
            {chat ? cc.chatNotSent : cc.roundNotSent}
            {cc.ourFault}
            {refunded && cc.failureNotCharged}
          </p>
        )}
      </div>
    </li>
  );
}, turnRowPropsEqual);

export default function WorkingLineTranscript({
  messages,
  failed = false,
  refunded = false,
  awaitingLabel = null,
  lastTurnAccessory = null,
  MathText,
  expandedRecent = EXPANDED_RECENT_TURNS,
  renderImages,
  studentMessageAccessory,
  assistantMessageAccessory,
  sessionId = "",
  mode = "solve",
  className = "",
  pendingIndicator = null,
  pendingPool = "solve",
  pendingPhase = "reasoning",
  pendingContext,
  onEditNodeAnnotation,
  aiBusy = false,
  thinkingSecondsById,
  focusTurn,
  onRedrawDiagram,
  onMarkAction,
  initialStudentText = "",
}: WorkingLineTranscriptProps) {
  const studentText=[initialStudentText, studentDiagramText(Array.isArray(messages)?messages:[])].join("\n\n");
  const waiting = useBounceMotion(pendingPool, pendingPhase, { ...pendingContext, active: pendingContext?.active ?? Boolean(pendingIndicator) });
  const pendingPresence = usePresence(waiting.present);
  const reducedMotion = useReducedMotion();
  const [expanded, setExpanded] = useState(false);
  const [visibleCount, setVisibleCount] = useState(COLLAPSED_PAGE_SIZE);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const anchorRef = useRef<ConversationAnchor | null>(null);

  const turns = applyFailureState(turnsFromMessages(messages, mode), failed);
  const marksIndex = useMemo(() => buildMarksIndex(messages), [messages]);
  // 聊天里学生的话是"说话"，做题里是"作答"：前者不需要 vellum 盒子，
  // 否则闲聊会变成一墙灰块。节点标签同理 —— 闲聊时状态不是主线，标签是噪音。
  const chat = mode === "chat";
  const groups = groupTurns(turns, expandedRecent);
  // 回调类 prop 每次渲染都是新函数，会让轮次的 memo 失效：换成引用稳定的转发函数，
  // 调用时取最新的回调；是否传了回调由 has* 决定（有无变化仍会触发重渲染）。
  const actionsRef = useRef({ onRedrawDiagram, onMarkAction, onEditNodeAnnotation });
  actionsRef.current = { onRedrawDiagram, onMarkAction, onEditNodeAnnotation };
  const stableRedraw = useCallback(() => actionsRef.current.onRedrawDiagram?.(), []);
  const stableMarkAction = useCallback((text: string) => actionsRef.current.onMarkAction?.(text), []);
  const stableEdit = useCallback<EditNodeAnnotation>(
    (messageId, edit) => actionsRef.current.onEditNodeAnnotation?.(messageId, edit) ?? Promise.resolve(false),
    [],
  );
  const redrawProp = onRedrawDiagram ? stableRedraw : undefined;
  const markActionProp = onMarkAction ? stableMarkAction : undefined;
  const editProp = onEditNodeAnnotation ? stableEdit : undefined;
  const marksFor = (turn: Turn) => ({
    replyMarks: turn.assistant ? marksIndex.byReply.get(messageKey(turn.assistant)) : undefined,
    sheetMarks: turn.student ? marksIndex.byStudent.get(messageKey(turn.student)) : undefined,
  });

  /*
    换了一条会话就收起折叠区。
    转录组件不会因为 messages 变了而重新挂载（聊天页"新对话"、做题页"换一题"
    都是在同一位置换内容），不重置的话上一条会话的展开状态会带过来。

    判据优先用真正的会话 id；旧数据没有 id 时退回"只看第一条消息"
    （见 transcriptSessionKey），再没有就用运行期随机标识。

    两条性质都要保住：
      · 换题 / 新对话 → 标识变 → 重置（正确）
      · 追加新消息   → 标识不变 → **不重置**（用户正在往上读时不能被打断）
    曾经用"条数 + 首末正文"，任何新消息都会重置展开状态，把正在阅读的旧轮次收起来。
  */
  const fallbackKeyRef = useRef<string | null>(null);
  if (fallbackKeyRef.current === null && typeof crypto !== "undefined" && crypto.randomUUID) {
    fallbackKeyRef.current = crypto.randomUUID();
  }
  const sessionKey = sessionId
    || transcriptSessionKey(messages)
    || fallbackKeyRef.current
    || "";
  useEffect(() => {
    setExpanded(false);
    setVisibleCount(COLLAPSED_PAGE_SIZE);
  }, [sessionKey]);

  const scrollElement = useCallback(
    () => rootRef.current?.closest<HTMLElement>(".msc-conversation-scroll") ?? null,
    [],
  );

  // 折叠/展开必须保持 scroll anchor，不允许页面跳走（契约 §D.5）。
  // 记录切换前的滚动几何，DOM 更新后按内容高度差校正；不动"是否跟随底部"的状态。
  const captureAnchor = useCallback(() => {
    const element = scrollElement();
    if (!element) return;
    anchorRef.current = captureConversationAnchor(element as never);
  }, [scrollElement]);

  useIsomorphicLayoutEffect(() => {
    const element = scrollElement();
    const anchor = anchorRef.current;
    if (!element || !anchor) return;
    anchorRef.current = null;

    // 按**视口里第一条可见的那一轮**恢复位置，而不是只补高度差：
    // 只补高度差会在"展开的正是眼前这一行"时把读者推走。
    const measure = (anchorId: string) => {
      // 不把历史/导入得到的 id 插进 CSS selector；id 不是 CSS 语法，
      // 也不应因为包含引号、反斜杠或括号而改变查询语义。
      const nodes = rootRef.current?.querySelectorAll<HTMLElement>(
        `[${CONVERSATION_ANCHOR_ATTRIBUTE}]`,
      );
      const node = Array.from(nodes || []).find(
        (candidate) => candidate.getAttribute(CONVERSATION_ANCHOR_ATTRIBUTE) === anchorId,
      );
      if (!node) return null;
      return node.getBoundingClientRect().top - element.getBoundingClientRect().top;
    };

    const next = restoreConversationScrollTop(
      anchor,
      element.scrollHeight,
      element.clientHeight,
      measure,
    );
    if (next === element.scrollTop) return;
    // 容器上有 scroll-behavior: smooth，直接赋值 scrollTop 会变成一段动画，
    // 看起来就像"页面跳走了"。锚点校正必须瞬时完成（契约 §D.5）。
    const previous = element.style.scrollBehavior;
    element.style.scrollBehavior = "auto";
    element.scrollTop = next;
    element.style.scrollBehavior = previous;
  }, [expanded, visibleCount, scrollElement]);

  useEffect(() => {
    if (!focusTurn) return;
    const collapsed = groups.find((group) => group.kind === "collapsed" && group.turns.some((turn) => turn.id === focusTurn.id));
    if (collapsed?.kind === "collapsed") {
      setExpanded(true);
      setVisibleCount(Math.max(COLLAPSED_PAGE_SIZE, collapsed.turns.findIndex((turn) => turn.id === focusTurn.id) + 1));
    }
  }, [focusTurn]);
  useIsomorphicLayoutEffect(() => {
    if (!focusTurn) return;
    const node = Array.from(rootRef.current?.querySelectorAll<HTMLElement>(`[${CONVERSATION_ANCHOR_ATTRIBUTE}]`) ?? [])
      .find((item) => item.getAttribute(CONVERSATION_ANCHOR_ATTRIBUTE) === focusTurn.id);
    const scroller = scrollElement();
    if (!node || !scroller) return;
    const top = node.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    const previousBehavior = scroller.style.scrollBehavior;
    scroller.style.scrollBehavior = "auto";
    scroller.scrollTo({ top: Math.max(0, top - 14), behavior: "auto" });
    scroller.style.scrollBehavior = previousBehavior;
  }, [focusTurn, expanded, visibleCount, scrollElement]);

  const toggleCollapsed = () => {
    captureAnchor();
    setExpanded((value) => !value);
    setVisibleCount(COLLAPSED_PAGE_SIZE);
  };

  const showMore = () => {
    captureAnchor();
    setVisibleCount((count) => count + COLLAPSED_PAGE_SIZE);
  };

  if (groups.length === 0 && !failed && !waiting.present) return null;

  return (
    <div
      ref={rootRef}
      className={`msc-working-line is-${mode}${className ? ` ${className}` : ""}`}
    >
      <ul className="msc-line-list">
        {groups.map((group, groupIndex) => {
          if (group.kind === "collapsed") {
            /*
              折叠区。收起时每轮一行 30px；**展开后必须恢复完整内容**：
              完整 AI 提问、学生完整原文、附图，都要能在这个入口拿回来
              （契约 §D.3）。曾经这里展开后仍只渲染 28 字前缀，等于展开无效。

              收起预览**只能**来自学生原话（契约 §D.2）。
            */
            const rows = expanded
              ? group.turns.slice(0, visibleCount)
              : group.turns;
            const remaining = expanded ? group.turns.length - rows.length : 0;

            return (
              <li
                key={`collapsed-${group.turns[0]?.id ?? "0"}`}
                className={`msc-line-item is-collapsed-group${expanded ? " is-expanded" : ""}`}
              >
                <ul className="msc-line-collapsed-rows">
                  {rows.map((turn, index) => (
                    <li
                      key={turn.id}
                      {...{ [CONVERSATION_ANCHOR_ATTRIBUTE]: turn.id }}
                      className={`msc-line-collapsed-row${expanded ? " is-open" : ""}`}
                    >
                      {index === 0 && !expanded ? (
                        <button
                          type="button"
                          className="msc-line-collapsed-toggle"
                          aria-expanded={false}
                          onClick={toggleCollapsed}
                        >
                          <span className="msc-line-collapsed-text">
                            {verbatimPrefix(collapsedPreview(group.turns, 28), 28)}
                          </span>
                          <span className="msc-line-collapsed-count">
                            {cc.moreRounds(group.hiddenCount)}
                          </span>
                        </button>
                      ) : expanded ? (
                        // 展开：恢复这一轮的完整内容
                        <div className={`msc-line-collapsed-body${reducedMotion ? "" : " msc-answer-enter"}`}>
                          <TurnBody key={`${sessionKey}:${turn.id}`} studentText={studentText} onRedrawDiagram={redrawProp} turn={turn} animate={false} MathText={MathText} mode={mode} renderImages={renderImages} studentMessageAccessory={studentMessageAccessory} assistantMessageAccessory={assistantMessageAccessory} thoughtSeconds={turn.assistant?.id ? thinkingSecondsById?.[turn.assistant.id] : undefined} {...marksFor(turn)} onMarkAction={markActionProp} />
                        </div>
                      ) : (
                        <span className="msc-line-collapsed-text">
                          {verbatimPrefix(studentPreviewText(turn.student?.text), 28) || cc.noText}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>

                {expanded && remaining > 0 && (
                  <button type="button" className="msc-line-collapsed-more" onClick={showMore}>
                    {cc.moreHidden(remaining)}
                  </button>
                )}
                {expanded && (
                  <button type="button" className="msc-line-collapsed-more" onClick={toggleCollapsed}>
                    {cc.collapseRounds(group.turns.length)}
                  </button>
                )}
              </li>
            );
          }

          const { turn } = group;
          const isOpener = group.kind === "opener";
          // 契约 §C：awaitingStudent = AI 问了、学生还没答（open turn）
          const isOpen = turn.awaitingStudent;
          /*
            流式输出会先塞一条空文本的 assistant 占位消息，delta 到达前它就是
            "AI 说了话、学生没回"——按 awaitingStudent 的定义会被判成 open turn。
            这时正文其实还是空的，AI 什么都还没问出来："正在等你"和下面的
            "思考中"占位会同时出现，自相矛盾（真实出现过的缺陷）。只有这一句
            AI 的话已经有可见文字时，才说明确实轮到学生了。
          */
          const assistantHasVisibleText = Boolean(turn.assistant?.text?.trim() || turn.assistant?.hasInlineDiagram);
          // 老师正在查作业（running / pending）时，下面的状态卡片就是"我在做事"的提示：这时不说"正在等你"。
          const checkInFlight = turn.assistant?.homeworkCheck?.status === "running" || turn.assistant?.homeworkCheck?.status === "pending";
          // 最后一轮的附加提示（记忆已更新）：跟在等待短语右侧，没有等待短语时单独一行。
          const accessory = groupIndex === groups.length - 1 && assistantHasVisibleText ? lastTurnAccessory : null;

          const isLast = groupIndex === groups.length - 1;
          const showAwaiting = isOpen && assistantHasVisibleText && !checkInFlight && awaitingLabel;
          return (
            <TurnItem
              key={turn.id}
              turn={turn}
              sessionKey={sessionKey}
              isOpener={isOpener}
              isOpen={isOpen}
              chat={chat}
              mode={mode}
              assistantLive={isLast && Boolean(pendingIndicator || pendingContext?.active || aiBusy) && !failed && turn.assistant?.generationStatus !== "incomplete"}
              replyStart={isLast && !isOpener && Boolean(turn.assistant) && (chat || !turn.student)}
              animate={!reducedMotion}
              studentText={studentText}
              MathText={MathText}
              renderImages={renderImages}
              studentMessageAccessory={studentMessageAccessory}
              assistantMessageAccessory={assistantMessageAccessory}
              thoughtSeconds={turn.assistant?.id ? thinkingSecondsById?.[turn.assistant.id] : undefined}
              {...marksFor(turn)}
              onRedrawDiagram={redrawProp}
              onMarkAction={markActionProp}
              onEditNodeAnnotation={editProp}
              aiBusy={aiBusy}
              awaitingLabel={showAwaiting ? awaitingLabel : null}
              accessory={accessory}
              refunded={refunded}
            />
          );
        })}

        {pendingPresence.present && (
          <li
            className="msc-line-item"
            data-presence={pendingPresence.phase}
            aria-hidden={!pendingPresence.open || waiting.motion === "gather" || undefined}
            {...(!pendingPresence.open || waiting.motion === "gather" ? { inert: "" } : {})}
          >
            <MotionRow present={waiting.present} className="is-line-height">
              <div className={`msc-line-item-pending${waiting.motion === "gather" ? " is-gathering" : ""}`}>
                <div className="msc-line-body">
                  <div className="msc-thinking-status" role="status" aria-live="polite">
                    <BounceDots key={waiting.motion} motion={waiting.motion} />
                    {waiting.motion !== "gather" && <span className="msc-line-pending-label">{pendingIndicator}</span>}
                  </div>
                </div>
              </div>
            </MotionRow>
          </li>
        )}
      </ul>
    </div>
  );
}
