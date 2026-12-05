import { paperUiCopy } from "../copy/paperUi.ts";
import { paperExplainCopy } from "../copy/paperExplain.ts";
import type { ChangeEvent, ReactNode } from "react";
import { ChevronLeft, ImagePlus, LockKeyhole, Pencil, Play, RotateCcw } from "lucide-react";
import { ImagePreviewStrip, type PreviewImage, type VoiceInputButtonComponent } from "./conversationParts.tsx";
import { activateHiddenFileInput } from "../ui/fileInputKeyboard.ts";
import VisualMathEditor from "../ui/LazyVisualMathEditor.tsx";
import { notebooksCopy } from "../copy/notebooks.ts";
import { reviewCopy } from "../copy/review.ts";
import { solvePageCopy as t } from "../copy/solvePage.ts";

import InkPad from "./InkPad.tsx";

type MathTextComponent = (props: { text: string }) => ReactNode;

type RedoPreparationProps = {
  problemText: string;
  problemImages: Array<{ dataUrl: string; base64?: string; mediaType?: string }>;
  redoTag: string;
  takeaway?: string;
  redoRecall: string;
  recallImages?: PreviewImage[];
  recallImageError?: string;
  VoiceInputButton?: VoiceInputButtonComponent;
  onSelectRecallImages?: (files: File[]) => void | Promise<void>;
  onRemoveRecallImage?: (index: number) => void;
  busy?: boolean;
  canUploadImages?: boolean;
  maxImages?: number;
  imageError?: string;
  editingProblem: boolean;
  MathText: MathTextComponent;
  onChangeProblem: (value: string) => void;
  onChangeRecall: (value: string) => void;
  onSelectImages?: (files: File[]) => void;
  onRemoveImage?: (index: number) => void;
  onOpenSubscription?: () => void;
  onToggleEdit: () => void;
  onStart: () => void;
  onExplain?: () => void;
  explainDisabled?: boolean;
  hideNavigation?: boolean;
  onBack: () => void;
  onSwitch: () => void;
  /**
   * 次级操作："查看上次完整对话"。只有这道题名下确实有可续的旧会话时才
   * 传入；不是每次重做都有旧对话可看，也不该替学生先决定要不要看。
   */
  onViewFullConversation?: () => void;
};

/**
 * 错题重做的准备态。
 *
 * 题目原文是可供模型使用的输入数据，不应默认塞进首页 textarea 让学生看到
 * LaTeX/Markdown 源码。这里先按聊天正文的 MathText 规范展示；确实需要修订
 * 题目时，在同一张题目卡片内打开编辑区，不把错题源文本挪到底部对话输入框。
 */
export default function RedoPreparation({
  problemText,
  problemImages,
  redoTag,
  takeaway,
  redoRecall,
  recallImages = [],
  recallImageError = "",
  VoiceInputButton,
  onSelectRecallImages,
  onRemoveRecallImage,
  busy = false,
  canUploadImages = false,
  maxImages = 4,
  imageError = "",
  editingProblem,
  MathText,
  onChangeProblem,
  onChangeRecall,
  onSelectImages,
  onRemoveImage,
  onOpenSubscription,
  onToggleEdit,
  onStart,
  onExplain,
  explainDisabled = false,
  hideNavigation = false,
  onBack,
  onSwitch,
  onViewFullConversation,
}: RedoPreparationProps) {
  const trimmedProblem = String(problemText || "").trim();
  const previewText = trimmedProblem || (problemImages.length ? t.imageProblem : t.untitledProblem);
  const canStart = Boolean(trimmedProblem || problemImages.length) && !busy;
  const canAddImage = problemImages.length < maxImages;

  const handleImageChange = (event: ChangeEvent<HTMLInputElement>) => {
    const available = Math.max(0, maxImages - problemImages.length);
    const selected = Array.from(event.target.files || []).slice(0, available);
    if (selected.length) onSelectImages?.(selected);
    event.target.value = "";
  };

  return (
    <div className="msc-redo-preparation">
      {!hideNavigation && <div className="msc-redo-backbar">
        <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={onBack}>
          <ChevronLeft size={14} aria-hidden="true" /> {notebooksCopy.solve.backToNotebook}
        </button>
        <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={onSwitch}>
          <RotateCcw size={14} aria-hidden="true" /> {t.nextProblem}
        </button>
      </div>}

      <div className="msc-redo-preparation-heading">
        <div>
          <h2>{t.redoTitle}</h2>
          <p className="msc-meta">{redoTag}</p>
        </div>
        <button
          type="button"
          className="msc-btn msc-btn-ghost msc-btn-sm"
          onClick={onToggleEdit}
          aria-expanded={editingProblem}
          aria-controls={editingProblem ? "redo-problem-editor" : undefined}
        >
          <Pencil size={14} aria-hidden="true" /> {editingProblem ? t.finishEditing : t.editProblem}
        </button>
      </div>

      <section className="msc-redo-problem-preview" aria-label={t.redoProblem}>
        <p className="msc-label">{editingProblem ? t.editProblem : t.thisProblem}</p>
        {editingProblem ? (
          <div className="msc-redo-problem-edit">
            <label className="msc-redo-problem-edit-label" htmlFor="redo-problem-editor">
              {t.problemText}
            </label>
            <VisualMathEditor
              id="redo-problem-editor"
              value={problemText}
              onChange={onChangeProblem}
              disabled={busy}
              autoFocus
              ariaLabel={t.visualEdit}
              placeholder={t.visualEditPlaceholder}
            />
            {/*
             * 图片仍然沿用原来的权限、数量和压缩入口；这里只把它从底部
             * HomeComposer 搬到同一张题目编辑卡片里。
             */}
            <div className="msc-redo-problem-edit-tools">
              {canUploadImages && canAddImage && (
                <label
                  className="msc-btn msc-btn-ghost msc-btn-sm"
                  role="button"
                  tabIndex={busy ? -1 : 0}
                  aria-disabled={busy || undefined}
                  onKeyDown={activateHiddenFileInput}
                >
                  <ImagePlus size={14} aria-hidden="true" /> {t.addImages}
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    className="msc-visually-hidden"
                    tabIndex={-1}
                    disabled={busy}
                    onChange={handleImageChange}
                  />
                </label>
              )}
              {!canUploadImages && (
                <button
                  type="button"
                  className="msc-btn msc-btn-ghost msc-btn-sm"
                  onClick={onOpenSubscription}
                  disabled={busy}
                >
                  <LockKeyhole size={14} aria-hidden="true" /> {t.addImages}
                </button>
              )}
              <span className="msc-meta">{t.editBoth}</span>
            </div>
            <ImagePreviewStrip prepareUploads images={problemImages} onRemove={onRemoveImage || null} compact label={t.problemImages} />
          </div>
        ) : (
          <>
            <div className="msc-redo-problem-copy">
              <MathText text={previewText} />
            </div>
            <ImagePreviewStrip images={problemImages} compact label={t.problemImages} />
          </>
        )}
        {imageError && <p className="msc-error-msg" role="status" aria-live="polite">{imageError}</p>}
        {takeaway && <p className="paper-explain-takeaway"><strong>{paperExplainCopy.takeaway}</strong><MathText text={takeaway} /></p>}
      </section>

      <label className="msc-redo-recall-label" htmlFor="redo-recall">{paperUiCopy.redoRecall}</label>
      <textarea
        id="redo-recall"
        className="msc-textarea"
        rows={3}
        value={redoRecall}
        disabled={busy}
        placeholder={t.recallPlaceholder}
        onChange={(event) => onChangeRecall(event.target.value)}
      />
      <div className="msc-redo-problem-edit-tools msc-redo-recall-tools">
        {VoiceInputButton && <VoiceInputButton value={redoRecall} onChange={onChangeRecall} label={t.recallVoice} disabled={busy} />}
        {canUploadImages ? (
          <label className="msc-btn msc-btn-ghost msc-btn-sm" role="button"
            tabIndex={busy || recallImages.length >= maxImages ? -1 : 0}
            aria-disabled={busy || recallImages.length >= maxImages || undefined}
            onKeyDown={activateHiddenFileInput}>
            <ImagePlus size={14} aria-hidden="true" /> {t.recallImages}
            <input type="file" accept="image/*" multiple className="msc-visually-hidden" tabIndex={-1}
              disabled={busy || recallImages.length >= maxImages}
              onChange={event => {
                const files = Array.from(event.target.files || []);
                if (files.length) onSelectRecallImages?.(files);
                event.target.value = "";
              }} />
          </label>
        ) : (
          <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={onOpenSubscription} disabled={busy}>
            <LockKeyhole size={14} aria-hidden="true" /> {t.recallImages}
          </button>
        )}
        {canUploadImages && onSelectRecallImages && <InkPad
          disabled={busy || recallImages.length >= maxImages}
          onSelectImages={onSelectRecallImages}
        />}
      </div>
      <ImagePreviewStrip prepareUploads images={recallImages} onRemove={busy ? null : onRemoveRecallImage || null} compact label={t.recallImages} />
      {recallImageError && <p className="msc-error-msg" role="status" aria-live="polite">{recallImageError}</p>}
      <p className="msc-meta">
        {t.recallHint}
      </p>

      <div className="msc-redo-start-row">
        <button
          type="button"
          className="msc-btn msc-btn-primary msc-redo-start"
          disabled={!canStart}
          onClick={onStart}
        >
          <Play size={15} aria-hidden="true" /> {editingProblem ? t.finishAndStart : t.startRedo}
        </button>
        {onExplain && (
          <button
            type="button"
            className="msc-btn msc-btn-ghost msc-redo-explain-side"
            disabled={explainDisabled}
            onClick={onExplain}
          >
            {reviewCopy.checkAttempt}
          </button>
        )}
      </div>

      {editingProblem && (
        <p className="msc-meta msc-redo-edit-hint">
          {t.editedHint}
        </p>
      )}

      {onViewFullConversation && (
        <button
          type="button"
          className="msc-btn msc-btn-ghost msc-btn-sm msc-redo-view-full"
          onClick={onViewFullConversation}
        >
          {t.viewLastConversation}
        </button>
      )}
    </div>
  );
}
