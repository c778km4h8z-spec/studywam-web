import { StudyImageUploadStatus } from "../images/StudyImageUploadStatus.tsx";
import { paperExplainCopy as copy } from "../copy/paperExplain.ts";
import PencilFrame from "../ui/PencilFrame.tsx";
import type { ReactNode } from "react";
import { ChevronDown, ChevronUp, ImagePlus, Loader2, LockKeyhole, RotateCcw, X } from "lucide-react";
import { activateHiddenFileInput } from "../ui/fileInputKeyboard.ts";
import ImageViewer from "../ui/ImageViewer.tsx";
import VisualMathEditor from "../ui/LazyVisualMathEditor.tsx";
import type { MathTextComponent } from "../ui/WorkingLineTranscript.tsx";
import type { CompressedStudyImage } from "../images/imageCompression.ts";
import type { VoiceInputButtonComponent } from "../solve/conversationParts.tsx";
import "./contextualExplain.css";
import "./paperExplain.css";

function RichText({ text, MathText }: { text: string; MathText?: MathTextComponent }) {
  if (typeof MathText === "function") return <MathText text={text} />;
  return <span>{text}</span>;
}

function summaryForProblem(problem: string, images: CompressedStudyImage[]): string {
  const text = String(problem || "").trim();
  if (text) return text;
  return images.length ? copy.imageProblem : copy.noProblem;
}

function ExplainImageStrip({
  images,
  onRemove,
  maxImagesThisTurn,
  onAdd,
  disabled,
}: {
  images: CompressedStudyImage[];
  onRemove: (index: number) => void;
  maxImagesThisTurn: number;
  onAdd: (files: File[]) => void;
  disabled?: boolean;
}) {
  if (!images.length) return null;
  return (
    <div className="msc-image-preview-row is-compact">
      {images.map((image, index) => (
        <div className="msc-image-preview-item" key={`${image.dataUrl?.slice(-20) || "image"}-${index}`}>
          <ImageViewer
            src={image.dataUrl}
            alt={copy.previewN(index + 1)}
            label={copy.imageN(index + 1)}
            className="msc-image-preview-viewer"
          />
          <StudyImageUploadStatus image={image} />
          <button type="button" onClick={() => onRemove(index)} aria-label={copy.removePreviewN(index + 1)}>
            <X size={12} aria-hidden="true" />
          </button>
        </div>
      ))}
      {images.length < maxImagesThisTurn && (
        <label
          className="msc-image-add-placeholder"
          role="button"
          tabIndex={disabled ? -1 : 0}
          aria-disabled={disabled || undefined}
          onKeyDown={activateHiddenFileInput}
        >
          <ImagePlus size={15} aria-hidden="true" />
          <span>{copy.addAnother}</span>
          <input
            type="file"
            accept="image/*"
            multiple
            className="msc-visually-hidden"
            tabIndex={-1}
            disabled={disabled}
            onChange={(event) => {
              const files = Array.from(event.target.files || []);
              if (files.length) onAdd(files);
              event.target.value = "";
            }}
          />
        </label>
      )}
    </div>
  );
}

interface ProblemEditorBarProps {
  open: boolean;
  onToggle: () => void;
  feedbackMode: boolean;
  problemChanged?: boolean;
  contextTag?: ReactNode;
  explainProblem: string;
  setExplainProblem: (next: string) => void;
  explainImages: CompressedStudyImage[];
  setExplainImages: (
    next: CompressedStudyImage[] | ((previous: CompressedStudyImage[]) => CompressedStudyImage[]),
  ) => void;
  maxImagesThisTurn: number;
  handleExplainImageSelect: (files: File[]) => void | Promise<void>;
  explainImgError?: string;
  explainBusy?: boolean;
  canUploadImages?: boolean;
  onOpenSubscription: () => void;
  onRecheck: () => void | Promise<void>;
  canRecheck: boolean;
  VoiceInputButton: VoiceInputButtonComponent;
  MathText?: MathTextComponent;
}

export function ProblemEditorBar({
  open,
  onToggle,
  feedbackMode,
  problemChanged, contextTag,
  explainProblem,
  setExplainProblem,
  explainImages,
  setExplainImages,
  maxImagesThisTurn,
  handleExplainImageSelect,
  explainImgError,
  explainBusy,
  canUploadImages,
  onOpenSubscription,
  onRecheck,
  canRecheck,
  VoiceInputButton,
  MathText,
}: ProblemEditorBarProps) {
  const summary = summaryForProblem(explainProblem, explainImages);
  return (
    <section className={`msc-problem-bar msc-explain-problem-bar paper-sheet${open ? " is-open" : ""}`}>
      <PencilFrame />
      {contextTag}
      <div className="msc-problem-bar-head is-toggleable">
        {explainImages.length ? (
          <ImageViewer
            src={explainImages[0].dataUrl}
            alt={copy.imageN(1)}
            label={copy.imageN(1)}
            className="msc-problem-bar-thumb-viewer"
          />
        ) : (
          <span className="msc-tag msc-tag-chapter">{copy.problemTag}</span>
        )}
        <button type="button" className="msc-problem-bar-toggle-button" onClick={onToggle} aria-expanded={open}>
          {/* 题目摘要里常带 LaTeX，必须走 MathText，否则页面上就是 $...$ 原文 */}
          <span className="msc-problem-bar-summary"><RichText text={summary} MathText={MathText} /></span>
          <span className="msc-problem-bar-toggle">
            {open ? copy.collapse : feedbackMode ? copy.viewEdit : copy.viewOriginal}
            {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </span>
        </button>
      </div>
      {open && (
        <div className="msc-problem-bar-body msc-problem-editor-body">
          <label className="msc-field-label" htmlFor="explain-problem-input">{copy.problemEditable}</label>
          {/*
            题面同时是学生要核对和可修改的输入源：编辑器负责可读显示，
            onChange 仍回传规范 LaTeX/Markdown 源文本给 prompt、历史和语音入口。
          */}
          <VisualMathEditor
            id="explain-problem-input"
            value={explainProblem}
            onChange={setExplainProblem}
            disabled={explainBusy}
            ariaLabel={copy.problemEditable}
            placeholder={copy.editPlaceholder}
          />
          <div className="msc-problem-editor-actions">
            {canUploadImages ? (
              explainImages.length < maxImagesThisTurn && (
                <label
                  className="msc-btn msc-btn-ghost msc-btn-sm msc-file-button"
                  role="button"
                  tabIndex={explainBusy ? -1 : 0}
                  aria-disabled={explainBusy || undefined}
                  onKeyDown={activateHiddenFileInput}
                >
                  {explainBusy ? <Loader2 size={14} className="msc-spin" /> : <ImagePlus size={14} />}
                  {copy.photoOrAlbum}
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    className="msc-visually-hidden"
                    tabIndex={-1}
                    disabled={explainBusy}
                    onChange={(event) => {
                      const files = Array.from(event.target.files || []);
                      if (files.length) handleExplainImageSelect(files);
                      event.target.value = "";
                    }}
                  />
                </label>
              )
            ) : (
              <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={onOpenSubscription}>
                <LockKeyhole size={14} /> {copy.upgradeForImages}
              </button>
            )}
            <VoiceInputButton
              value={explainProblem}
              onChange={setExplainProblem}
              label={copy.voiceProblem}
              disabled={explainBusy}
            />
            {feedbackMode && problemChanged && (
              <button
                type="button"
                className="msc-btn msc-btn-primary msc-btn-sm msc-problem-recheck"
                disabled={!canRecheck || explainBusy}
                onClick={onRecheck}
              >
                {explainBusy ? <Loader2 size={14} className="msc-spin" /> : <RotateCcw size={14} />}
                {copy.recheckNew}
              </button>
            )}
          </div>
          {canUploadImages && (
            <ExplainImageStrip
              images={explainImages}
              maxImagesThisTurn={maxImagesThisTurn}
              disabled={explainBusy}
              onAdd={handleExplainImageSelect}
              onRemove={(index) => setExplainImages((previous) => previous.filter((_, itemIndex) => itemIndex !== index))}
            />
          )}
          {explainImgError && <p className="msc-error-msg">{explainImgError}</p>}
          <p className="msc-chat-image-note">{copy.imageLimitNote(maxImagesThisTurn)}</p>
        </div>
      )}
    </section>
  );
}

