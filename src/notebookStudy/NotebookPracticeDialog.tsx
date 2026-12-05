import { useState } from "react";
import { notebookStudyCopy as copy } from "../copy/notebookStudy.ts";
import NotebookStudyDialog from "./NotebookStudyDialog.tsx";
import { NOTEBOOK_PRACTICE_STEM_LIMIT, NOTEBOOK_PRACTICE_SUBJECTS, notebookPracticeDefaultSubject, type NotebookPracticeCandidate } from "./notebookPractice.ts";
import { SUBJECTS } from "../study/subjects.ts";
import { displayTerm } from "../i18n/terms.ts";
import type { NotebookPracticeSaveInput } from "./types.ts";

export default function NotebookPracticeDialog({ notebookId, sessionId, candidates, defaultSubjectKey, onContinue, onClose }: {
  notebookId: string; sessionId: string; candidates: NotebookPracticeCandidate[]; defaultSubjectKey: string;
  onContinue: (input: NotebookPracticeSaveInput) => void; onClose: () => void;
}) {
  const latest = candidates.at(-1);
  const [messageId, setMessageId] = useState(latest?.id || "");
  const [problem, setProblem] = useState(latest?.text || "");
  const [subjectKey, setSubjectKey] = useState(() => notebookPracticeDefaultSubject(defaultSubjectKey));
  return <NotebookStudyDialog title={copy.savePractice} onClose={onClose}>
    <p className="msc-meta">{copy.practiceSaveHint}</p>
    <label className="msc-notebook-field"><span>{copy.practiceReplyLabel}</span><select className="msc-input" value={messageId} onChange={event => {
      const next = candidates.find(candidate => candidate.id === event.target.value);
      setMessageId(next?.id || ""); setProblem(next?.text || "");
    }}>{candidates.map(candidate => <option key={candidate.id} value={candidate.id}>{copy.practiceReply(candidate.round)}</option>)}</select></label>
    <label className="msc-notebook-field"><span>{copy.practiceSubjectLabel}</span><select className="msc-input" value={subjectKey} onChange={event => setSubjectKey(event.target.value)}>
      {NOTEBOOK_PRACTICE_SUBJECTS.map(key => <option key={key} value={key}>{displayTerm(SUBJECTS[key].label)}</option>)}
    </select></label>
    <label className="msc-notebook-field"><span>{copy.practiceStemLabel}</span><textarea className="msc-input msc-notebook-practice-stem" rows={6}
      value={problem} onChange={event => setProblem(event.target.value)} aria-label={copy.practiceStemLabel} /></label>
    {problem.trim().length > NOTEBOOK_PRACTICE_STEM_LIMIT && <p className="msc-error-msg" role="status" aria-live="polite">{copy.practiceStemTooLong(NOTEBOOK_PRACTICE_STEM_LIMIT)}</p>}
    <div className="msc-notebook-modal-actions">
      <button type="button" className="msc-btn msc-btn-secondary" onClick={onClose}>{copy.cancel}</button>
      <button type="button" className="msc-btn msc-btn-primary" disabled={!messageId || !problem.trim() || problem.trim().length > NOTEBOOK_PRACTICE_STEM_LIMIT} onClick={() => onContinue({ notebookId, sessionId, messageId, problem: problem.trim(), subjectKey })}>{copy.practiceContinueSave}</button>
    </div>
  </NotebookStudyDialog>;
}
