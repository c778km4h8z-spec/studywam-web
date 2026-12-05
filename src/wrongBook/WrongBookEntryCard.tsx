import { ImagePlus, Layers, Pencil, Trash2 } from "lucide-react";
import ActionMenu from "../ui/ActionMenu.tsx";
import InlineRename from "../ui/InlineRename.tsx";
import MathText from "../ui/MathText.tsx";
import StoredImageGallery from "../ui/StoredImageGallery.tsx";
import { entryImageIds } from "../study/studyData.ts";
import { notebooksCopy } from "../copy/notebooks.ts";
import {
  WRONG_BOOK_TITLE_MAX_LENGTH,
  normalizeWrongBookTitle,
  wrongBookProblemNeedsPreview,
  wrongBookTitleFor,
} from "./wrongBookTitle.ts";
import WrongBookContentEditor from "./WrongBookContentEditor.tsx";
import WrongBookStuckPoint from "./WrongBookStuckPoint.tsx";
import ClassificationEditor from "./ClassificationEditor.tsx";
import { displayTerm } from "../i18n/terms.ts";
import { OTHER_TERM, UNFILLED_REASON } from "../study/subjects.ts";
import { storedProblemText } from "../study/questionLabel.ts";

export type WrongBookEntryCardEntry = {
  id: string;
  problem?: string;
  title?: string;
  chapter?: string;
  chapterDetail?: string;
  category?: string;
  categoryDetail?: string;
  subject?: string;
  imageId?: string | null;
  imageIds?: string[];
  cloudImageMissing?: boolean;
  [key: string]: unknown;
};

export interface WrongBookEntryCardProps {
  entry: WrongBookEntryCardEntry;
  due?: boolean;
  meta?: string;
  chapters: string[];
  subjectKey: string;
  subjectLabel?: string;
  sectionLabel?: string;
  notebookSections?: Array<{ id: string; name: string }>;
  showSubject?: boolean;
  onAddTopic: (subjectKey: string) => string | null;
  editing?: boolean;
  contentEditing?: boolean;
  onRedo?: () => void;
  onExplain?: () => void;
  onEdit: () => void;
  onEditContent: () => void;
  onMove?: () => void;
  onSaveContent: (changes: unknown) => void;
  onRename: (title: string) => void;
  canEditImages: boolean;
  loadImage: (imageId: string) => Promise<unknown>;
  onDelete: () => void;
  onSave: (updates: unknown) => void;
  onCancel: () => void;
  onSaveStuckPoint?: (entryId: string, text: string) => Promise<void> | void;
  onConfirmStuckPoint?: (entryId: string) => void;
  onClearStuckPoint?: (entryId: string) => void;
}

function reasonLabel(entry: WrongBookEntryCardEntry): string {
  if (entry.category === OTHER_TERM && entry.categoryDetail?.trim()) return entry.categoryDetail.trim();
  return entry.category && entry.category !== UNFILLED_REASON ? displayTerm(entry.category) : "";
}

export default function WrongBookEntryCard({
  entry, due = false, meta, chapters, subjectKey, subjectLabel, sectionLabel, notebookSections, showSubject = false,
  onAddTopic, editing, onRedo, onExplain, onEdit, contentEditing, onEditContent, onMove,
  onSaveContent, onRename, canEditImages, loadImage, onDelete, onSave, onCancel,
  onSaveStuckPoint, onConfirmStuckPoint, onClearStuckPoint,
}: WrongBookEntryCardProps) {
  const title = wrongBookTitleFor(entry);
  const titleSource = normalizeWrongBookTitle(entry.title) || storedProblemText(entry.problem) || title;
  const reason = reasonLabel(entry);
  const images = entryImageIds(entry);
  return (
    <article className={`msc-notebook-entry${due ? " is-due" : ""}`}>
      <div className="msc-notebook-entry-summary">
        <div className="msc-entry-tags">
          {showSubject && subjectLabel && <span>{displayTerm(subjectLabel)}</span>}
          {sectionLabel && <span>{sectionLabel}</span>}
          {reason && <span>{reason}</span>}
          {images.length > 0 && <span>{notebooksCopy.notebook.entryImages(images.length)}</span>}
        </div>
        {meta && <div className={`msc-notebook-review-time${due ? " is-due" : ""}`}>{meta}</div>}
      </div>
      <div className="msc-entry-title-row">
        <InlineRename value={title} ariaLabel={notebooksCopy.notebook.entryName(title)} maxLength={WRONG_BOOK_TITLE_MAX_LENGTH} normalizeValue={normalizeWrongBookTitle} renderValue={() => <MathText text={titleSource} />} onSave={onRename} />
      </div>
      {wrongBookProblemNeedsPreview(entry) && <div className="msc-entry-problem"><MathText text={storedProblemText(entry.problem)} /></div>}
      {entry.cloudImageMissing && <div className="msc-entry-image-placeholder" role="note"><ImagePlus size={14} aria-hidden="true" /><span>{notebooksCopy.notebook.cloudImageMissing}</span></div>}
      <WrongBookStuckPoint entry={entry} onSave={onSaveStuckPoint as (id: string, text: string) => Promise<void> | void} onConfirm={onConfirmStuckPoint} onClear={onClearStuckPoint} mode="display" />
      <StoredImageGallery imageIds={images} loadImage={loadImage as (id: string) => Promise<{ blob?: Blob } | null>} label={notebooksCopy.notebook.imagesLabel} compact className="msc-entry-image-gallery" />
      <div className="msc-notebook-entry-actions">
        {onRedo && <button type="button" className="msc-btn msc-btn-secondary msc-btn-sm" onClick={onRedo}>{notebooksCopy.notebook.redo}</button>}
        {onExplain && <button type="button" className="msc-btn msc-btn-text msc-btn-sm" onClick={onExplain}>{notebooksCopy.notebook.explain}</button>}
        <span className="msc-notebook-entry-action-spacer" />
        <ActionMenu triggerAriaLabel={notebooksCopy.notebook.entryMoreActions(title)} menuAriaLabel={notebooksCopy.notebook.entryMenu(title)} items={[
          { id: "edit", label: notebooksCopy.notebook.editContent, icon: <Pencil size={16} />, onSelect: onEditContent },
          { id: "move", label: notebooksCopy.notebook.moveTo, icon: <Layers size={16} />, disabled: !onMove, onSelect: () => onMove?.() },
          { id: "details", label: notebooksCopy.notebook.editDetails, icon: <Pencil size={16} />, onSelect: onEdit },
          { id: "delete", label: notebooksCopy.notebook.deleteEntry, icon: <Trash2 size={16} />, danger: true, onSelect: onDelete },
        ]}>
          {() => <WrongBookStuckPoint entry={entry} onSave={onSaveStuckPoint as (id: string, text: string) => Promise<void> | void} onConfirm={onConfirmStuckPoint} onClear={onClearStuckPoint} mode="controls" />}
        </ActionMenu>
      </div>
      {contentEditing && <WrongBookContentEditor entry={entry as { id: string; problem?: string; imageId?: string; imageIds?: string[] }} canEditImages={canEditImages} loadImage={loadImage as (id: string) => Promise<{ blob?: Blob } | null>} onSave={onSaveContent as (changes: { problem: string; retainedImageIds: string[]; newFiles: File[] }) => Promise<void>} onCancel={onEditContent} />}
      {editing && <ClassificationEditor entry={entry} chapters={chapters} notebookSections={notebookSections} subjectKey={subjectKey} onAddTopic={onAddTopic} title={notebooksCopy.classification.title} onSave={onSave as never} onCancel={onCancel} />}
    </article>
  );
}
