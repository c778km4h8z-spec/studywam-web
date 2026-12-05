import { useRef } from "react";
import type useWrongBookActions from "../wrongBook/useWrongBookActions.ts";
import type useNotebookPicker from "../notebooks/useNotebookPicker.ts";
import type { Notebook } from "../notebooks/notebookModel.ts";
import type { WrongBookEntry } from "../study/runtimeTypes.ts";
import { UNCLASSIFIED_TOPIC, UNFILLED_REASON, SUBJECTS } from "../study/subjects.ts";
import { displayTerm } from "../i18n/terms.ts";
import { notebookStudyCopy as copy } from "../copy/notebookStudy.ts";
import { notebookPracticeCandidates, notebookPracticeSourceId, isNotebookPracticeSubject, NOTEBOOK_PRACTICE_STEM_LIMIT, type NotebookPracticeMessage } from "./notebookPractice.ts";
import type { NotebookPracticeSaveInput, NotebookStudySelection } from "./types.ts";

type Dependencies = {
  ownerId: string;
  ownerRef: React.MutableRefObject<string>;
  canStudy: boolean;
  notebooks: readonly Notebook[];
  entries: readonly WrongBookEntry[];
  conversation: readonly NotebookPracticeMessage[];
  sessionId: string;
  selection: NotebookStudySelection | null;
  picker: Pick<ReturnType<typeof useNotebookPicker>, "request" | "markSaved">;
  addEntry: ReturnType<typeof useWrongBookActions>["addEntry"];
};

export default function useNotebookPracticeSaver(dependencies: Dependencies) {
  const latest = useRef(dependencies);
  latest.current = dependencies;
  const inFlight = useRef(false);
  return async (input: NotebookPracticeSaveInput): Promise<{ entryId: string; notebookName: string } | null> => {
    const initial = latest.current;
    const current = () => initial.ownerRef.current === initial.ownerId && latest.current.ownerId === initial.ownerId
      && latest.current.canStudy && latest.current.sessionId === input.sessionId
      && latest.current.selection?.notebookId === input.notebookId && latest.current.selection.studyMode === "practice"
      && latest.current.notebooks.some(book => book.id === input.notebookId);
    if (inFlight.current || !current() || !isNotebookPracticeSubject(input.subjectKey) || !input.problem.trim() || input.problem.trim().length > NOTEBOOK_PRACTICE_STEM_LIMIT
      || !notebookPracticeCandidates(initial.conversation).some(candidate => candidate.id === input.messageId)) return null;
    const generatedQuestionId = notebookPracticeSourceId(input.sessionId, input.messageId);
    const existing = initial.entries.find(entry => entry.generatedQuestionId === generatedQuestionId);
    if (existing) return { entryId: existing.id, notebookName: initial.notebooks.find(book => book.id === existing.notebookId)?.name || copy.deletedNotebook };
    inFlight.current = true;
    try {
      const choice = await initial.picker.request({ subjectKey: input.subjectKey,
        subjectName: displayTerm(SUBJECTS[input.subjectKey].label), preferredNotebookId: input.notebookId, includeReason: false });
      if (!choice || !current() || !latest.current.notebooks.some(book => book.id === choice.notebookId)) return null;
      const synced = latest.current.entries.find(entry => entry.generatedQuestionId === generatedQuestionId);
      if (synced) return { entryId: synced.id, notebookName: latest.current.notebooks.find(book => book.id === synced.notebookId)?.name || copy.deletedNotebook };
      if (!notebookPracticeCandidates(latest.current.conversation).some(candidate => candidate.id === input.messageId)) return null;
      const entryId = await latest.current.addEntry(input.problem.trim(), UNCLASSIFIED_TOPIC, UNFILLED_REASON, input.subjectKey,
        [], false, { historySessionId: input.sessionId }, {
          source: "generated_practice", generatedQuestionId, notebookId: choice.notebookId, sectionId: choice.sectionId,
        });
      if (!entryId) return null;
      if (!current()) return null;
      initial.picker.markSaved(choice);
      return { entryId, notebookName: choice.notebookName };
    } finally { inFlight.current = false; }
  };
}
