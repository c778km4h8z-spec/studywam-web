import { StudyImageUploadStatus } from "../images/StudyImageUploadStatus.tsx";
import SearchToggle from "../search/SearchToggle.tsx";
import type { EditNodeAnnotation } from "../study/nodeAnnotation.ts";
import HandIcon from "../ui/HandIcon.tsx";
// 做题页和聊天页共用的三块对话零件。抽出来是因为聊天从做题页里分出去、
// 成了 dock 上独立的一个去处后，两页要显示同样的气泡、同样的输入条；
// 留在 SolvePage 里就只能靠 import 一个页面组件来拿它们。
import ThinkingToggle from "../ai/ThinkingToggle.tsx";
import SocraticTutorToggle from "../ai/SocraticTutorToggle.tsx";
import ComposerToolsMenu from "../ui/ComposerToolsMenu.tsx";
import MemoryNotice from "../memory/MemoryNotice.tsx";
import TeacherToolActions from "./TeacherToolActions.tsx";
import { useEffect, useId, useRef, useState, type ComponentType, type ReactNode } from "react";
import {
  ImagePlus,
  Loader2,
  LockKeyhole,
  RotateCcw,
  Send,
  Square,
  X,
} from "lucide-react";
import StatusPhrase from "../ui/StatusPhrase.tsx";
import ThinkingElapsed from "../ui/ThinkingElapsed.tsx";
import {
  INITIAL_STATUS_PHRASE,
  ELAPSED_AFTER_SECONDS,
  awaitingStudentPhrase,
  isImmediateStatusPhase,
} from "../ui/statusPhrases.ts";
import { imageFilesFromClipboard } from "../images/pasteImages.ts";
import ImageViewer from "../ui/ImageViewer.tsx";
import WorkingLineTranscript, { type MathTextComponent } from "../ui/WorkingLineTranscript.tsx";
import { bouncePhaseForContext } from "../ui/bounceMotion.ts";
import { bounceMessageContext } from "../ui/bounceMessageContext.ts";
import type { StatusPool } from "../ui/statusPhrases.ts";
import { useAutosizeTextarea } from "../ui/useAutosizeTextarea.ts";
import { activateHiddenFileInput } from "../ui/fileInputKeyboard.ts";
import { IME_COMPOSING_CLASS, isSubmitEnter } from "../ui/imeKeyboard.ts";
import type { TranscriptMode, TranscriptMessage } from "../ui/workingLineModel.ts";
import { conversationCopy as cc } from "../copy/conversation.ts";
import type { TeacherChoicePick } from "../teacherTools/storedChoices.ts";
import type { TeacherChoiceAction } from "../../shared/teacherTools.ts";

// 语音输入按钮由外层注入（做题页/讲解页/聊天页各自传实现）。形状取自
// VoiceInputButton 的 props：value 容错、onChange 回填字符串。
export type VoiceInputButtonProps = {
  value: unknown;
  onChange: (next: string) => void;
  disabled?: boolean;
  label?: string;
};
export type VoiceInputButtonComponent = ComponentType<VoiceInputButtonProps>;

// 转录里的消息形状由 workingLineModel 容错解析，这里只按本组件真正读到的两个字段约束；
// 索引签名让 App.jsx（仍是 JS）组装的消息对象都能直接传进来。
export type ConversationMessage = {
  role?: string;
  generationStatus?: string;
  [key: string]: unknown;
};

// 重试上下文在 useSolveSession 里组装（save 是函数、resume 是续传标记等），
// 本组件只判断「有没有」和「是续传还是重试」，所以用宽松形状。
export type RetryContext = {
  resume?: unknown;
  save?: unknown;
  [key: string]: unknown;
};

export type PreviewImage = { dataUrl?: string; base64?: string; mediaType?: string; preparation?: { id: string; state: "preparing" | "failed" } };

interface ImagePreviewStripProps {
  images: PreviewImage[];
  onRemove?: ((index: number) => void) | null;
  compact?: boolean;
  prepareUploads?: boolean;
  label?: string;
}

export function ImagePreviewStrip({ images, onRemove = null, compact = false, prepareUploads = false, label = cc.problemPreview }: ImagePreviewStripProps) {
  if (!images.length) return null;
  return (
    <div className={`msc-image-preview-row${compact ? " is-compact" : ""}`}>
      {images.map((image, index) => (
        <div className="msc-image-preview-item" key={`${image.dataUrl?.slice(-20) || "image"}-${index}`}>
          <ImageViewer
            src={image.dataUrl}
            alt={`${label} ${index + 1}`}
            label={`${label} ${index + 1}`}
            className="msc-image-preview-viewer"
          />
          {prepareUploads && <StudyImageUploadStatus image={image} />}
          {onRemove && (
            <button type="button" onClick={() => onRemove(index)} aria-label={cc.removeImage(label, index + 1)}>
              <X size={12} aria-hidden="true" />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

interface ChatMessagesProps {
  conversation: ConversationMessage[];
  studentMessageAccessory?: (message: TranscriptMessage) => ReactNode;
  /** Under an assistant message (the review item buttons, F19 R2). */
  assistantMessageAccessory?: (message: TranscriptMessage) => ReactNode;
  aiBusy?: boolean;
  solveThinkingPhase?: string;
  /** 服务端通知的这段思考从何时开始；null 表示没有在思考（或关闭了思考）。 */
  thinkingStartedAt?: number | null;
  /** 老师自己说的一句话（服务端推理摘要，P6）；只在等待时显示，不存进正文、历史、云端。 */
  liveStatusText?: string;
  /** 本次会话里每条回答想了几秒，只在内存里。 */
  thinkingSecondsById?: Record<string, number>;
  statusPool?: string;
  transcriptMode?: string;
  theme?: string;
  sessionId?: string;
  apiError?: ReactNode;
  apiErrorRefunded?: boolean;
  retryContext?: RetryContext | null;
  onRetry?: () => void;
  onRedrawDiagram?:()=>void;
  onEditNodeAnnotation?: EditNodeAnnotation;
  /** 学生点了老师提议下的「好，开始」：发一条可见消息并带上这个令牌。缺省时不显示确认按钮。 */
  onTeacherConsent?: (token: string) => void;
  onChooseChoice?: (label: string, action?: TeacherChoiceAction, pick?: TeacherChoicePick) => void;
  /** Starts today's review from the button under the answer. Hidden when the plan cannot run review. */
  onStartReview?: () => void;
  reviewEnabled?: boolean;
  /** 只读展示（老师对话里往上翻到的旧段）：不显示「等你回答」、回答下的按钮和标注入口，也不带重试 / 重画。 */
  readOnly?: boolean;
  /** 主页老师对话（S7）：画成左右气泡，不折叠旧的轮次。样式在 src/teacherThread/teacherBubbles.css。 */
  bubbles?: boolean;
  MathText: MathTextComponent;
}

/**
 * V2 Phase 2：对话不再是左右气泡，而是挂在一条脊线上的 turn。
 *
 * `WorkingLineTranscript` 只负责转录本身（节点、提问、学生原文、折叠）；
 * 请求失败的重试与退款说明仍然留在这里，因为它属于请求状态，不属于转录。
 */
export function ChatMessages({
  conversation,
  studentMessageAccessory,
  assistantMessageAccessory,
  aiBusy = false,
  solveThinkingPhase = "reasoning",
  thinkingStartedAt = null,
  liveStatusText = "",
  thinkingSecondsById,
  statusPool = "solve",
  transcriptMode = "solve",
  theme = "day",
  sessionId = "",
  apiError,
  apiErrorRefunded,
  retryContext,
  onRetry,
  onRedrawDiagram,
  MathText,
  onEditNodeAnnotation,
  onTeacherConsent,
  onChooseChoice,
  onStartReview,
  reviewEnabled = true,
  readOnly = false,
  bubbles = false,
}: ChatMessagesProps) {
  const discovering = statusPool === "solve" && solveThinkingPhase === "discovering";
  // The previous assistant turn may already contain text while this request is
  // still waiting for its first delta. The phase is the request-local source
  // of truth: it switches to composing only when the current stream has
  // delivered visible text.
  const baseMotionContext = bounceMessageContext(conversation, solveThinkingPhase === "composing");
  // A tool or search status that is already showing wins over the teacher's own line.
  const liveText = isImmediateStatusPhase(solveThinkingPhase) ? "" : liveStatusText;
  const motionContext = { ...baseMotionContext, liveStatus: Boolean(liveText) };
  const currentReplyHasText = motionContext.answerStarted;
  const resolvedPhase = bouncePhaseForContext(statusPool, solveThinkingPhase, motionContext);
  // Only drawing overrides the request phase; a live status line changes the motion, not the phase.
  const specialPhase = resolvedPhase === "drawing" ? "drawing" : "";
  // A stopped partial or a completed-but-unsaved answer did reach the model.
  // Keep its explicit error/status below; do not add a false "not sent" node.
  const retainedReply = conversation.at(-1)?.role === "assistant"
    && (conversation.at(-1)?.generationStatus === "incomplete" || Boolean(retryContext?.save));
  // 学习记忆的「已记住」提示只挂在最新一条回答下方；生成中不显示。
  const lastAnswerId = !readOnly && !aiBusy && conversation.at(-1)?.role === "assistant" ? String(conversation.at(-1)?.id || "") : "";
  return (
    <>
      {/*
        等待反馈分两种，与 V2 画面一致：
          · 轮到学生（AI 刚问完）—— open 节点那一轮下方写"正在等你 · 不着急"
            （夜间是"夜深了 · 慢慢来"），**立刻**显示，页面不做任何"正在处理"的暗示。
          · 轮到 AI（学生刚说完）—— 显示我们正在做什么。这里必须马上出现，
            否则学生发完会以为什么都没发生。
      */}
      <WorkingLineTranscript
        className={bubbles ? "is-bubbles" : undefined}
        expandedRecent={bubbles ? 100000 : undefined}
        messages={conversation}
        studentMessageAccessory={studentMessageAccessory}
        assistantMessageAccessory={assistantMessageAccessory}
        failed={Boolean(apiError) && !retryContext?.resume && !retainedReply}
        refunded={Boolean(apiErrorRefunded)}
        sessionId={sessionId}
        mode={transcriptMode as TranscriptMode}
        MathText={MathText}
        onRedrawDiagram={!aiBusy && !readOnly ? onRedrawDiagram : undefined}
        awaitingLabel={readOnly ? null : awaitingStudentPhrase(theme)}
        lastTurnAccessory={lastAnswerId ? <><MemoryNotice messageId={lastAnswerId} /><TeacherToolActions messageId={lastAnswerId} onConsent={onTeacherConsent} onChooseChoice={onChooseChoice} onStartReview={onStartReview} reviewEnabled={reviewEnabled} /></> : null}
        onEditNodeAnnotation={transcriptMode === "solve" && !readOnly ? onEditNodeAnnotation : undefined}
        thinkingSecondsById={thinkingSecondsById}
        onMarkAction={onChooseChoice && !readOnly ? (text: string) => onChooseChoice(text) : undefined}
        aiBusy={Boolean(aiBusy)}
        pendingPool={statusPool as StatusPool}
        pendingPhase={solveThinkingPhase}
        pendingContext={{ ...motionContext, active: Boolean(aiBusy), cancelled: motionContext.cancelled || Boolean(apiError) }}
        pendingIndicator={
          aiBusy && (
            !currentReplyHasText && (
              <>
                <StatusPhrase
                  pool={statusPool}
                  phase={specialPhase || solveThinkingPhase}
                  lead={discovering ? cc.discoveringLead : INITIAL_STATUS_PHRASE}
                  srLabel={discovering ? cc.discoveringSr : cc.thinkingSr}
                  liveText={specialPhase ? "" : liveText}
                  skipDelayWhenReducedMotion={false}
                />
                {!specialPhase && !isImmediateStatusPhase(solveThinkingPhase) && thinkingStartedAt !== null
                  ? <ThinkingElapsed startedAt={thinkingStartedAt} minSeconds={ELAPSED_AFTER_SECONDS} /> : null}
              </>
            )
          )
        }
      />
      {apiError && !readOnly && (
        <div className="msc-ai-error">
          <p className="msc-error-msg">{apiError}</p>
          {apiErrorRefunded && <p className="msc-meta">{cc.failureNotCharged}</p>}
          {retryContext && (
            <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" disabled={aiBusy} onClick={onRetry}>
              {aiBusy ? <Loader2 size={14} className="msc-spin" /> : <RotateCcw size={14} />}
              {retryContext?.resume ? cc.continueReply : cc.retry}
            </button>
          )}
        </div>
      )}
    </>
  );
}

interface ChatComposerProps {
  quotePreview?: ReactNode;
  focusRequest?: number;
  canUploadImages?: boolean;
  chatImages: PreviewImage[];
  maxImagesThisTurn: number;
  chatImageBusy?: boolean;
  aiBusy?: boolean;
  chatImgError?: ReactNode;
  onSelectImages: (files: File[]) => void;
  onRemoveImage?: (index: number) => void;
  onOpenSubscription?: () => void;
  chatInput: string;
  setChatInput: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  VoiceInputButton: VoiceInputButtonComponent;
  placeholder?: string;
  inputLabel?: string;
  imageLabel?: string;
  voiceLabel?: string;
  sendLabel?: string;
  imageNote?: string | null;
  belowRow?: ReactNode;
  sendBlocked?: boolean;
  focusInput?: boolean;
  /** Enables the solve-only tutor preference; chat and notebook composers leave it hidden. */
  showSocraticTutor?: boolean;
}

export function ChatComposer({
  canUploadImages,
  chatImages,
  maxImagesThisTurn,
  chatImageBusy = false,
  aiBusy = false,
  chatImgError,
  onSelectImages,
  onRemoveImage,
  onOpenSubscription,
  chatInput,
  setChatInput,
  onSend,
  onStop,
  VoiceInputButton,
  placeholder = cc.placeholder,
  inputLabel = cc.inputLabel,
  imageLabel = cc.imageLabel,
  voiceLabel = cc.voiceLabel,
  sendLabel = cc.sendLabel,
  imageNote,
  belowRow = null,
  sendBlocked = false,
  focusInput = false,
  showSocraticTutor = false,
  quotePreview = null,
  focusRequest = 0,
}: ChatComposerProps) {
  const inputRef = useAutosizeTextarea(chatInput);
  // Sending while the reply is still coming marks the message to go out the moment it finishes; it stays in the box
  // (still editable) until then.
  const [queued, setQueued] = useState(false);
  const [imeComposing, setImeComposing] = useState(false);
  const hasMessage = Boolean(chatInput.trim() || chatImages.length);
  const canSend = hasMessage
    && !aiBusy
    && !chatImageBusy
    && !sendBlocked;
  const resolvedImageNote = imageNote === undefined
    ? cc.imageNote(maxImagesThisTurn)
    : imageNote;
  const showImageAction = !canUploadImages || chatImages.length < maxImagesThisTurn;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const fileInputId = useId();
  const imageActionDisabled = Boolean(chatImageBusy || aiBusy || (canUploadImages && chatImages.length >= maxImagesThisTurn));
  // First item of the phone "+" sheet. The click handler opens the picker synchronously (same user gesture, iOS needs that).
  const renderAddImageItem = (close: () => void) => (
    <button
      type="button"
      className="msc-composer-tools-item msc-chat-add-image-item"
      disabled={imageActionDisabled}
      onClick={() => {
        if (!canUploadImages) { close(); onOpenSubscription?.(); return; }
        fileInputRef.current?.click();
        close();
      }}
    >
      {canUploadImages ? <HandIcon name="image" /> : <LockKeyhole size={15} />}
      <span>{cc.addImage}</span>
    </button>
  );
  const send = () => {
    if (aiBusy) { if (chatInput.trim() && !sendBlocked) setQueued(true); return; }
    if (canSend) onSend();
  };
  useEffect(() => {
    if (!queued || aiBusy || chatImageBusy) return;
    setQueued(false);
    if (canSend) onSend();
  }, [queued, aiBusy, chatImageBusy]);
  useEffect(() => { if (queued && !chatInput.trim()) setQueued(false); }, [queued, chatInput]);

  useEffect(() => {
    if (focusInput && !aiBusy && !chatImageBusy) {
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [focusInput, aiBusy, chatImageBusy]);

  useEffect(() => {
    if (focusRequest && !aiBusy && !chatImageBusy) inputRef.current?.focus({ preventScroll: true });
  }, [focusRequest]);

  return (
    <div className="msc-chat-composer msc-composer">
      {quotePreview}
      <ImagePreviewStrip prepareUploads images={chatImages} onRemove={onRemoveImage} label={cc.roundImages} />
      <div className={`msc-chat-composer-row${showImageAction ? "" : " without-image-action"}`}>
        {/* One hidden file input that lives in the composer itself (never inside the "+" sheet, which unmounts when it closes
            and would drop the change event). The wide-screen label and the phone sheet item both open it. */}
        {canUploadImages ? (
          chatImages.length < maxImagesThisTurn && (
            <label
              className="msc-btn msc-btn-ghost msc-btn-sm msc-chat-image-button"
              role="button"
              tabIndex={chatImageBusy || aiBusy ? -1 : 0}
              aria-disabled={chatImageBusy || aiBusy || undefined}
              aria-label={imageLabel}
              onKeyDown={activateHiddenFileInput}
            >
              {chatImageBusy ? <Loader2 size={15} className="msc-spin" /> : <HandIcon name="image" />}
              <span>{chatImageBusy ? cc.processing : cc.addImage}</span>
              <input
                ref={fileInputRef}
                id={fileInputId}
                className="msc-chat-file-input msc-visually-hidden"
                type="file"
                accept="image/*"
                multiple
                tabIndex={-1}
                disabled={Boolean(chatImageBusy || aiBusy)}
                onChange={(event) => {
                  const files = Array.from(event.target.files || []);
                  if (files.length) onSelectImages(files);
                  event.target.value = "";
                }}
              />
            </label>
          )
        ) : (
          <button
            type="button"
            className="msc-btn msc-btn-ghost msc-btn-sm msc-chat-image-button"
            onClick={onOpenSubscription}
            aria-label={cc.upgradeForImages}
          >
            <LockKeyhole size={15} /> <span>{cc.addImage}</span>
          </button>
        )}
        {/* Phones (≤560px, phoneSlim.css): the switches fold into the "+" and only the ones that are on stay as icons here, like the home composer. */}
        <div className="msc-chat-phone-tools">
          <ComposerToolsMenu leading={renderAddImageItem}><ThinkingToggle /><SearchToggle />{showSocraticTutor && <SocraticTutorToggle />}</ComposerToolsMenu>
          <ThinkingToggle /><SearchToggle />{showSocraticTutor && <SocraticTutorToggle />}
        </div>
        <textarea
          ref={inputRef}
          className={`msc-input msc-composer-input${imeComposing ? ` ${IME_COMPOSING_CLASS}` : ""}`}
          rows={1}
          placeholder={placeholder}
          aria-label={inputLabel}
          aria-keyshortcuts={imeComposing ? undefined : "Enter"}
          value={chatInput}
          onCompositionStart={() => setImeComposing(true)}
          onCompositionEnd={() => setImeComposing(false)}
          onKeyDown={(event) => {
            // Enter 发送；Shift+Enter 换行（多行输入框的默认行为，不拦截）；
            // 中文/日文输入法拼字中的回车不能当发送处理。
            if (isSubmitEnter(event)) {
              event.preventDefault();
              send();
            }
          }}
          onChange={(event) => setChatInput(event.target.value)}
          onPaste={(event) => {
            if (aiBusy || chatImageBusy || !canUploadImages || chatImages.length >= maxImagesThisTurn) return;
            const files = imageFilesFromClipboard(event.clipboardData);
            if (!files.length) return;
            event.preventDefault();
            onSelectImages(files);
          }}
        />
        <VoiceInputButton value={chatInput} onChange={setChatInput} label={voiceLabel} disabled={chatImageBusy} />
        {aiBusy && chatInput.trim() && !queued && (
          <button type="button" className="msc-btn msc-btn-ghost msc-chat-stop" aria-label={cc.stop} title={cc.stop} onClick={onStop}>
            <Square size={15} />
          </button>
        )}
        <button
          type="button"
          className="msc-btn msc-btn-primary msc-chat-send"
          aria-label={aiBusy ? (chatInput.trim() && !queued ? cc.queueSend : cc.stop) : sendLabel}
          title={aiBusy && chatInput.trim() && !queued ? cc.queueSend : undefined}
          disabled={aiBusy ? false : !canSend}
          // Stop means stop: it also cancels the queued send, and the message stays in the box.
          onClick={aiBusy && (!chatInput.trim() || queued) ? () => { setQueued(false); onStop(); } : send}
        >
          <span className="msc-chat-send-glyph" aria-hidden="true">
            {aiBusy && (!chatInput.trim() || queued) ? <Square size={22} /> : <HandIcon name="send" />}
          </span>
        </button>
      </div>
      {queued && aiBusy && (
        <p className="msc-chat-queued" role="status">
          <span>{cc.queuedHint}</span>
          <button type="button" className="msc-btn msc-btn-text" onClick={() => setQueued(false)}>{cc.cancelQueued}</button>
        </p>
      )}
      <div className="msc-composer-tools"><ThinkingToggle /><SearchToggle />{showSocraticTutor && <SocraticTutorToggle />}</div>
      {belowRow}
      {chatImgError && <p className="msc-error-msg">{chatImgError}</p>}
      {resolvedImageNote && <p className="msc-chat-image-note">{resolvedImageNote}</p>}
    </div>
  );
}
