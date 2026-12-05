import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Presence from "../ui/Presence.tsx";
import NotebookPracticeDialog from "../notebookStudy/NotebookPracticeDialog.tsx";
import NotebookMessageMaterialButton from "../notebookStudy/NotebookMessageMaterialButton.tsx";
import { notebookPracticeCandidates } from "../notebookStudy/notebookPractice.ts";
import { useReplyQuote } from "../replyQuote/useReplyQuote.ts";
import { ReplyQuoteProvider, ReplyQuotePreview } from "../replyQuote/ReplyQuote.tsx";
import type { QuotedReplyReference } from "../../shared/quotedReply.ts";
import { RotateCcw } from "lucide-react";
import {
  ChatComposer,
  ChatMessages,
  type ConversationMessage,
  type PreviewImage,
  type RetryContext,
  type VoiceInputButtonComponent,
} from "../solve/conversationParts.tsx";
import ConversationScroll from "../ui/ConversationScroll.tsx";
import { countStudentMessages } from "../ui/conversationScroll.ts";
import type { TranscriptMessage } from "../ui/workingLineModel.ts";
import type { MathTextComponent } from "../ui/WorkingLineTranscript.tsx";
import { conversationCopy as cc } from "../copy/conversation.ts";
import TeacherByline from "../teacher/TeacherByline.tsx";
import { teacherToolsCopy } from "../copy/teacherTools.ts";
import { canExecuteReview } from "../review/reviewAccess.ts";
import { NOTEBOOK_STUDY_MODES } from "../../shared/notebookStudy.ts";
import { notebookStudyCopy as studyCopy } from "../copy/notebookStudy.ts";
import type { NotebookChatView, NotebookPracticeSaveInput } from "../notebookStudy/types.ts";
import "../notebookStudy/notebookStudy.css";

// App.jsx 目前仍是 JS，组装这个页面的对象没有统一类型；这里只声明本组件按名读取的部分。
interface ChatThreadView {
  conversation: ConversationMessage[];
  busy?: boolean;
  phase?: string;
  liveStatusText?: string;
  error?: string;
  errorRefunded?: boolean;
  retryContext?: RetryContext | null;
  images: PreviewImage[];
  input: string;
  sessionId?: string;
  retry: () => void;
  redrawDiagram?:()=>void;
  reset: () => void;
  setInput: (value: string) => void;
  send: (text?: string, quote?: QuotedReplyReference, options?: { toolConsent?: { token: string } }) => void | Promise<void>;
  stop: () => void;
}

interface ChatPageProps {
  replyQuoteOwnerId?: string;
  theme?: string;
  greeting?: ReactNode;
  thread: ChatThreadView;
  localStorageError?: ReactNode;
  usageCheckError?: ReactNode;
  usageBlocked?: boolean;
  canUploadImages?: boolean;
  maxImagesThisTurn: number;
  imageBusy?: boolean;
  imageError?: ReactNode;
  onSelectImages: (files: File[]) => void;
  // ImagePreviewStrip 按下标移除已选图片，所以这里收到的是序号而不是 id。
  onRemoveImage?: (index: number) => void;
  onOpenSubscription?: () => void;
  MathText: MathTextComponent;
  VoiceInputButton: VoiceInputButtonComponent;
  entitlement: { reason?: unknown };
  UsageBlockedNotice: React.ComponentType<{
    reason?: unknown;
    upgradeHint?: string;
    onOpenSubscription?: () => void;
  }>;
  handleTabChange: (tab: string) => void;
  hasFeature?: (key: string) => boolean;
  onStartReview?: () => void;
  sessionActions?: ReactNode;
  notebookStudy?: NotebookChatView;
}

/**
 * 聊天页。
 *
 * 它以前是做题页里的一个分支，靠一个"这一轮要做什么"的选择器分岔——那等于把
 * 导航塞进了内容区：用户每开一次做题页都要先回答一个问题，而聊天明明和做题
 * 是平级的两个去处。现在它就是 dock 上的一个 tab，进来直接能说话。
 */
export default function ChatPage({
  replyQuoteOwnerId = "",
  theme = "day",
  greeting,
  thread,
  localStorageError,
  usageCheckError,
  usageBlocked,
  canUploadImages,
  maxImagesThisTurn,
  imageBusy,
  imageError,
  onSelectImages,
  onRemoveImage,
  onOpenSubscription,
  MathText,
  VoiceInputButton,
  entitlement,
  UsageBlockedNotice,
  handleTabChange,
  hasFeature = () => true,
  onStartReview,
  sessionActions = null,
  notebookStudy,
}: ChatPageProps) {
  const empty = thread.conversation.length === 0;
  const reviewEnabled = canExecuteReview(hasFeature);
  const [practiceOpen, setPracticeOpen] = useState(false);
  const [practiceSaving, setPracticeSaving] = useState(false);
  const [practiceNotice, setPracticeNotice] = useState("");
  const [practiceError, setPracticeError] = useState("");
  const practiceScope = notebookStudy ? `${thread.sessionId || ""}:${notebookStudy.selection.notebookId}:${notebookStudy.selection.studyMode}:${notebookStudy.writable}` : "";
  const practiceScopeRef = useRef(practiceScope);
  practiceScopeRef.current = practiceScope;
  useEffect(() => { setPracticeOpen(false); setPracticeSaving(false); setPracticeNotice(""); setPracticeError(""); }, [practiceScope]);
  const practiceCandidates = notebookStudy?.selection.studyMode === "practice" ? notebookPracticeCandidates(thread.conversation) : [];
  const savePractice = async (input: NotebookPracticeSaveInput) => {
    const savingScope = practiceScope;
    // Close this editor before the existing notebook picker takes focus.
    setPracticeOpen(false); setPracticeSaving(true); setPracticeError(""); setPracticeNotice("");
    try {
      const saved = await notebookStudy?.onSavePractice(input);
      if (saved && practiceScopeRef.current === savingScope) setPracticeNotice(studyCopy.practiceSaved(saved.notebookName));
    } catch (error) { if (practiceScopeRef.current === savingScope) setPracticeError((error as Error).message || studyCopy.practiceSaveFailed); }
    finally { if (practiceScopeRef.current === savingScope) setPracticeSaving(false); }
  };

  const [quoteFocusRequest, setQuoteFocusRequest] = useState(0);
  const reply = useReplyQuote({ ownerId: replyQuoteOwnerId, sessionId: thread.sessionId || "", messages: thread.conversation,
    busy: Boolean(thread.busy), onPrepare: () => setQuoteFocusRequest(value => value + 1) });
  const studentMessageAccessory = useCallback((message: TranscriptMessage) => {
    if (!notebookStudy?.writable || notebookStudy.missing) return null;
    const source = thread.conversation.find(candidate => candidate.role === "user" && candidate.id === message.id);
    return source ? <NotebookMessageMaterialButton notebookId={notebookStudy.selection.notebookId} sectionId={notebookStudy.selection.sectionId}
      message={source} writable={notebookStudy.writable} /> : null;
  }, [thread.conversation, notebookStudy]);
  const send = () => {
    if (!reply.quote) return thread.send();
    const prepared = reply.prepareSend(thread.input);
    if (!prepared) return;
    const pending = thread.send(thread.input, prepared.reference);
    reply.didSend();
    return pending;
  };

  return (
    <ReplyQuoteProvider value={reply.context}>
    <section className={`msc-session-page msc-chat-page${notebookStudy ? " has-notebook-study-chat" : ""}`}>
      <header className="msc-session-header">
        {notebookStudy ? <div className="msc-notebook-study-chat-heading">
          <div className="msc-session-identity"><TeacherByline /><p className="msc-label">{studyCopy.chatTitle(notebookStudy.name)}</p></div>
          <div className="msc-notebook-study-chat-mode">
            <label><span className="msc-visually-hidden">{studyCopy.chatModeLabel}</span><select value={notebookStudy.selection.studyMode}
              aria-label={studyCopy.chatModeLabel} disabled={thread.busy || !notebookStudy.writable}
              onChange={event => notebookStudy.onSelectMode(event.target.value as typeof notebookStudy.selection.studyMode)}>
              {NOTEBOOK_STUDY_MODES.map(mode => <option key={mode} value={mode}>{studyCopy.modes[mode]}</option>)}
            </select></label>
            {!notebookStudy.missing && <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={notebookStudy.onOpenNotebook}>{studyCopy.openNotebook}</button>}
          </div>
          <p className="msc-meta msc-notebook-study-context">{notebookStudy.writable ? studyCopy.reads : studyCopy.notReading}</p>
        </div> : <div className="msc-session-identity"><TeacherByline /><p className="msc-label">{cc.chatTitle}</p></div>}
        {sessionActions}
      </header>

      {localStorageError && <p className="msc-error-msg msc-session-global-error">{localStorageError}</p>}
      {usageCheckError && <p className="msc-error-msg msc-session-global-error">{usageCheckError}</p>}
      {practiceError && <p className="msc-error-msg msc-session-global-error" role="status" aria-live="polite">{practiceError}</p>}
      {practiceNotice && <p className="msc-meta" role="status">{practiceNotice}</p>}
      {notebookStudy?.writable && notebookStudy.selection.studyMode === "review" && <div className="msc-notebook-study-mode-actions">
        <button type="button" className="msc-btn msc-btn-secondary" disabled={thread.busy} onClick={() => notebookStudy.onOpenReview("wrong")}>{studyCopy.reviewWrong}</button>
        <button type="button" className="msc-btn msc-btn-secondary" disabled={thread.busy} onClick={() => notebookStudy.onOpenReview("cards")}>{studyCopy.reviewCards}</button>
      </div>}
      {notebookStudy?.writable && notebookStudy.selection.studyMode === "practice" && practiceCandidates.length > 0 && <div className="msc-notebook-study-mode-actions">
        <button type="button" className="msc-btn msc-btn-secondary" disabled={thread.busy || practiceSaving} onClick={() => { setPracticeError(""); setPracticeNotice(""); setPracticeOpen(true); }}>{practiceSaving ? studyCopy.saving : studyCopy.savePractice}</button>
      </div>}
      <Presence durationToken="--dur-fast">{practiceOpen && notebookStudy?.writable && notebookStudy.selection.studyMode === "practice" && <NotebookPracticeDialog
        notebookId={notebookStudy.selection.notebookId} sessionId={thread.sessionId || ""} candidates={practiceCandidates} defaultSubjectKey={notebookStudy.defaultSubjectKey}
        onClose={() => setPracticeOpen(false)} onContinue={input => void savePractice(input)} />}</Presence>

      {empty && usageBlocked ? (
        <div className="msc-session-scroll">
          <UsageBlockedNotice
            reason={entitlement.reason}
            upgradeHint={cc.chatUpgradeHint}
            onOpenSubscription={() => handleTabChange("subscription")}
          />
        </div>
      ) : (
      <div className={`msc-conversation-column${empty ? " msc-chat-empty-state" : ""}`}>
        {empty ? (
          <div className="msc-conversation-scroll msc-chat-welcome-scroll">
            <div className="msc-chat-welcome-copy">
              <h2>{notebookStudy ? studyCopy.chatWelcome : greeting}</h2>
              {notebookStudy && <p className="msc-chat-welcome-lead">{studyCopy.modeHints[notebookStudy.selection.studyMode]}</p>}
              {!thread.busy && (
                <div className="msc-chat-starters" role="group" aria-label={cc.chatStartersLabel}>
                  {(notebookStudy?.writable ? [studyCopy.startPrompts[notebookStudy.selection.studyMode]] : Object.values(cc.chatStarters)).map((starter) => (
                    <button key={starter} type="button" className="msc-chat-starter" onClick={() => thread.setInput(starter)}>
                      {starter}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          <ConversationScroll
            sendKey={countStudentMessages(thread.conversation)}
            sendScope={thread.sessionId || ""}
            contentKey={`${thread.conversation.length}:${thread.busy ? "busy" : "idle"}:${thread.phase}:${thread.error ? "error" : ""}`}
          >
            <ChatMessages
              theme={theme}
              statusPool="chat"
              transcriptMode="chat"
              sessionId={thread.sessionId}
              conversation={thread.conversation}
              studentMessageAccessory={notebookStudy?.writable && !notebookStudy.missing ? studentMessageAccessory : undefined}
              aiBusy={thread.busy}
              solveThinkingPhase={thread.phase}
              liveStatusText={thread.liveStatusText}
              apiError={thread.error}
              apiErrorRefunded={thread.errorRefunded}
              retryContext={thread.retryContext}
              onRetry={thread.retry}
              onRedrawDiagram={thread.redrawDiagram}
              onTeacherConsent={token => { void thread.send(teacherToolsCopy.consentMessage, undefined, { toolConsent: { token } }); }}
              onChooseChoice={label => { void thread.send(label); }}
              onStartReview={onStartReview}
              reviewEnabled={reviewEnabled}
              MathText={MathText}
            />
          </ConversationScroll>
        )}

        {!empty && (
          <div className="msc-session-meta-row">
            <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={thread.reset}>
              <RotateCcw size={14} /> {cc.newChat}
            </button>
          </div>
        )}

        {usageBlocked && !thread.busy ? (
          <UsageBlockedNotice
            reason={entitlement.reason}
            upgradeHint={cc.chatUpgradeHint}
            onOpenSubscription={() => handleTabChange("subscription")}
          />
        ) : <ChatComposer
          canUploadImages={canUploadImages}
          chatImages={thread.images}
          maxImagesThisTurn={maxImagesThisTurn}
          chatImageBusy={imageBusy}
          aiBusy={thread.busy}
          chatImgError={imageError}
          onSelectImages={onSelectImages}
          onRemoveImage={onRemoveImage}
          onOpenSubscription={onOpenSubscription}
          chatInput={thread.input}
          setChatInput={thread.setInput}
          onSend={send}
          sendBlocked={Boolean(reply.quote && !thread.input.trim())}
          quotePreview={<ReplyQuotePreview quote={reply.quote} onRemove={() => { reply.remove(); setQuoteFocusRequest(value => value + 1); }} status={reply.status} />}
          focusRequest={quoteFocusRequest}
          onStop={thread.stop}
          VoiceInputButton={VoiceInputButton}
          placeholder={notebookStudy?.writable ? studyCopy.chatPlaceholder : cc.chatPlaceholder}
          inputLabel={cc.chatInput}
          imageLabel={cc.chatImage}
          sendLabel={cc.send}
          imageNote={cc.chatImageNote(maxImagesThisTurn)}
        />}
      </div>
      )}
    </section>
    </ReplyQuoteProvider>
  );
}
