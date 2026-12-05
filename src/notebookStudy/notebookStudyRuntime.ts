import { buildNotebookContext } from "../../shared/notebookStudyContext.ts";
import type { Locale } from "../../shared/i18n.ts";
import { todayReviewDayKey } from "../review/reviewQueue.ts";
import type { Notebook } from "../notebooks/notebookModel.ts";
import type { StudyCard, WrongBookEntry } from "../study/runtimeTypes.ts";
import type { NotebookStudySelection, NotebookStudyRequestContext } from "./types.ts";

type ContextInput = {
  enabled: boolean;
  canStudy: boolean;
  notebooks: readonly Notebook[];
  entries: readonly WrongBookEntry[];
  cards: readonly StudyCard[];
  locale: Locale;
  now?: Date;
  timeZone?: string;
};

/** Rebuilt for every answer/retry so moved items, deleted books and downgrades apply immediately. */
export function notebookRequestContext(selection: NotebookStudySelection, input: ContextInput): NotebookStudyRequestContext | undefined {
  if (!input.enabled || !input.canStudy) return undefined;
  const notebook = input.notebooks.find(book => book.id === selection.notebookId);
  if (!notebook) return undefined;
  const timeZone = input.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const context = buildNotebookContext({
    notebook, entries: input.entries, cards: input.cards,
    today: todayReviewDayKey(input.now, timeZone), locale: input.locale, timeZone,
    sectionId: selection.sectionId, entryIds: selection.entryIds, cardIds: selection.cardIds,
  });
  return {
    notebookId: notebook.id, studyMode: selection.studyMode, l1: context.l1.text,
    ...(context.l2 ? { l2: context.l2.text } : {}),
  };
}
