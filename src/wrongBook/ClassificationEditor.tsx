import { useState } from "react";
import { notebooksCopy } from "../copy/notebooks.ts";
import { displayTerm } from "../i18n/terms.ts";
import { CATEGORIES, OTHER_TERM, UNCLASSIFIED_TOPIC, UNFILLED_REASON } from "../study/subjects.ts";


export interface ClassificationEditorProps {
  entry: { id: string; chapter?: string; chapterDetail?: string; category?: string; categoryDetail?: string; sectionId?: string | null } | null | undefined;
  chapters: string[];
  notebookSections?: Array<{ id: string; name: string }>;
  subjectKey: string;
  onAddTopic: (subjectKey: string) => string | null;
  onSave: (updates: { chapter?: string; chapterDetail?: string; category: string; categoryDetail: string; sectionId?: string | null }) => void;
  onCancel: () => void;
  title?: string;
}

export default function ClassificationEditor({
  entry, chapters, notebookSections, subjectKey, onAddTopic, onSave, onCancel, title = notebooksCopy.classification.title,
}: ClassificationEditorProps) {
  const initialTopic = entry?.chapter === OTHER_TERM && entry.chapterDetail?.trim()
    ? entry.chapterDetail.trim() : entry?.chapter || UNCLASSIFIED_TOPIC;
  const allowedTopics = [...new Set([...(chapters || []), OTHER_TERM, UNCLASSIFIED_TOPIC])];
  const [topic, setTopic] = useState(allowedTopics.includes(initialTopic) ? initialTopic : UNCLASSIFIED_TOPIC);
  const [reason, setReason] = useState(entry?.category || UNFILLED_REASON);
  const [reasonDetail, setReasonDetail] = useState(entry?.categoryDetail || "");
  const [sectionId, setSectionId] = useState(entry?.sectionId || "");
  const inNotebook = Array.isArray(notebookSections);
  if (!entry) return null;
  return (
    <div className="msc-classification-editor">
      <div className="msc-classification-title">{title}</div>
      <p className="msc-meta">{notebooksCopy.classification.hint}</p>
      <div className="msc-classification-grid">
        {inNotebook ? <label className="msc-classification-field" htmlFor={`section-${entry.id}`}>
          <span>{notebooksCopy.classification.section}</span>
          <select id={`section-${entry.id}`} className="msc-input" value={sectionId} onChange={(event) => setSectionId(event.target.value)}>
            <option value="">{notebooksCopy.notebook.noSection}</option>
            {notebookSections.map((section) => <option key={section.id} value={section.id}>{section.name}</option>)}
          </select>
        </label> : <label className="msc-classification-field" htmlFor={`topic-${entry.id}`}>
          <span>{notebooksCopy.classification.section}</span>
          <select id={`topic-${entry.id}`} className="msc-input" value={topic} onChange={(event) => {
            if (event.target.value === "__custom__") {
              const name = onAddTopic(subjectKey);
              if (name) setTopic(name);
            } else setTopic(event.target.value);
          }}>
            {allowedTopics.map((option) => <option key={option} value={option}>{displayTerm(option)}</option>)}
            <option value="__custom__">{notebooksCopy.classification.newSection}</option>
          </select>
        </label>}
        <label className="msc-classification-field" htmlFor={`reason-${entry.id}`}>
          <span>{notebooksCopy.classification.reason}</span>
          <select id={`reason-${entry.id}`} className="msc-input" value={reason} onChange={(event) => setReason(event.target.value)}>
            {[...CATEGORIES, UNFILLED_REASON].map((option) => <option key={option} value={option}>{displayTerm(option)}</option>)}
          </select>
        </label>
      </div>
      {reason === OTHER_TERM && <input className="msc-input msc-classification-detail" value={reasonDetail} onChange={(event) => setReasonDetail(event.target.value)} placeholder={notebooksCopy.classification.customReason} aria-label={notebooksCopy.classification.customReason} />}
      <div className="msc-classification-actions">
        <button type="button" className="msc-btn msc-btn-primary msc-btn-sm" onClick={() => onSave({
          ...(inNotebook ? { sectionId: sectionId || null } : { chapter: topic || UNCLASSIFIED_TOPIC, chapterDetail: "" }),
          category: reason === UNFILLED_REASON ? "" : reason,
          categoryDetail: reason === OTHER_TERM ? reasonDetail.trim() : "",
        })}>{notebooksCopy.classification.save}</button>
        <button type="button" className="msc-btn msc-btn-secondary msc-btn-sm" onClick={onCancel}>{notebooksCopy.classification.cancel}</button>
      </div>
    </div>
  );
}
