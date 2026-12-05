import { paperLibraryCopy as copy } from "../copy/paperLibrary.ts";
import type { ReactNode } from "react";
import { notebooksCopy } from "../copy/notebooks.ts";
import { displayNotebookCover, type Notebook } from "./notebookModel.ts";

export default function NotebookCover({
  notebook,
  wrongCount,
  cardCount,
  dueCount = 0,
  actions,
  onOpen,
  pending = false,
}: {
  notebook?: Notebook;
  wrongCount: number;
  cardCount: number;
  dueCount?: number;
  actions?: ReactNode;
  onOpen: () => void;
  pending?: boolean;
}) {
  const name = pending ? notebooksCopy.shelf.pending : notebook?.name || "";
  return (
    <article className={`msc-notebook-cover${pending ? " is-pending" : ""}`}>
      <button type="button" className="msc-notebook-cover-open" onClick={onOpen} aria-label={notebooksCopy.shelf.openNotebook(name)}>
        {!pending && <span className={`msc-notebook-paper cover-${displayNotebookCover(notebook?.cover || "plain")}`} aria-hidden="true" />}
        {!pending && <span className="msc-notebook-spine" aria-hidden="true" />}
        <strong className="paper-book-label">{name}</strong>
        <span className="paper-book-count paper-meta">{copy.bookCount(wrongCount, cardCount)}</span>
      </button>
      <div className="msc-notebook-info">
        <span className={dueCount ? "msc-notebook-due" : "paper-meta"}>{dueCount ? copy.today(dueCount) : copy.noneToday}</span>
        {actions && <div className="msc-notebook-cover-actions">{actions}</div>}
      </div>
    </article>
  );
}
