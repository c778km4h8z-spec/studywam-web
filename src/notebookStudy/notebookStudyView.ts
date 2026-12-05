import { isNotebookStudyMode, validNotebookStudyId } from "../../shared/notebookStudy.ts";
import { recentHistory, type HistorySession } from "../history.ts";
import { notebookStudyCopy as copy } from "../copy/notebookStudy.ts";
import type { Notebook } from "../notebooks/notebookModel.ts";
import type { NotebookPageTab, NotebookStudySelection } from "./types.ts";

export function notebookPageTab(value: unknown, enabled: boolean, canStudy: boolean): NotebookPageTab {
  if (value === "cards") return "cards";
  if (enabled && (value === "conversations" || value === "materials")) return value;
  if (value === "wrong") return "wrong";
  return enabled && canStudy ? "conversations" : "wrong";
}

export function notebookConversations(sessions: readonly HistorySession[], notebookId: string): HistorySession[] {
  return recentHistory(sessions.filter(session => session.notebookId === notebookId));
}

export function notebookSelection(value: Record<string, unknown> | null | undefined): NotebookStudySelection | null {
  return validNotebookStudyId(value?.notebookId)
    ? { notebookId: value.notebookId, studyMode: isNotebookStudyMode(value.studyMode) ? value.studyMode : "ask" }
    : null;
}

export function notebookHistoryLabel(session: HistorySession, notebooks: readonly Notebook[]): string {
  if (!validNotebookStudyId(session.notebookId)) return "";
  const book = notebooks.find(item => item.id === session.notebookId);
  const mode = isNotebookStudyMode(session.studyMode) ? copy.modes[session.studyMode] : "";
  return copy.historyLabel(book?.name || copy.deletedNotebook, mode);
}
