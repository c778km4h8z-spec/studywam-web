import { paperLibraryCopy as copy } from "../copy/paperLibrary.ts";
import { displayNotebookCover } from "./notebookModel.ts";
import { useMemo, useState, type ComponentProps, type ReactNode } from "react";
import { ArrowLeft, Layers, Palette, Trash2 } from "lucide-react";
import ActionMenu from "../ui/ActionMenu.tsx";
import InlineRename from "../ui/InlineRename.tsx";
import WrongBookRoute from "../wrongBook/WrongBookRoute.tsx";
import CardsRoute from "../flashcards/CardsRoute.tsx";
import { notebooksCopy } from "../copy/notebooks.ts";
import type { Notebook, NotebookCover } from "./notebookModel.ts";
import "./notebooks.css";
import { notebookStudyCopy as studyCopy } from "../copy/notebookStudy.ts";
import type { NotebookPageTab, NotebookStudyRouteData } from "../notebookStudy/types.ts";
import "../notebookStudy/notebookStudy.css";

type Entry = { id: string; notebookId?: string; sectionId?: string | null; status?: string; nextReview?: unknown; [key: string]: unknown };
type Card = { id: string; notebookId?: string; sectionId?: string | null; status?: string; nextReview?: unknown; [key: string]: unknown };

export default function NotebookPage({
  notebook,
  pending = false,
  tab,
  entries,
  cards,
  wrongBookProps,
  cardsProps,
  canUseWrongBook,
  canUseCards,
  daysUntil,
  onBack,
  onSelectTab,
  onOpenReview,
  onRename,
  onChangeCover,
  onManageSections,
  onDelete,
  study,
  conversations,
  onStudy,
  onEditBrief,
  canManage = true,
}: {
  notebook: Notebook | null;
  pending?: boolean;
  tab: NotebookPageTab;
  entries: Entry[];
  cards: Card[];
  wrongBookProps: ComponentProps<typeof WrongBookRoute>;
  cardsProps: ComponentProps<typeof CardsRoute>;
  canUseWrongBook: boolean;
  canUseCards: boolean;
  daysUntil: (value: any) => number;
  onBack: () => void;
  onSelectTab: (tab: NotebookPageTab) => void;
  onOpenReview: () => void;
  onRename: (name: string) => void;
  onChangeCover: (cover: NotebookCover) => void;
  onManageSections: () => void;
  onDelete: () => void;
  study?: NotebookStudyRouteData;
  conversations?: ReactNode;
  onStudy?: () => void;
  onEditBrief?: () => void;
  canManage?: boolean;
}) {
  const [sectionId, setSectionId] = useState<string>("all");
  const title = pending ? notebooksCopy.shelf.pending : notebook?.name || notebooksCopy.notebook.missing;
  const sections = useMemo(() => [...(notebook?.sections || [])].sort((a, b) => a.sortOrder - b.sortOrder), [notebook]);
  const validSections = new Set(sections.map((section) => section.id));
  const inSection = (item: { sectionId?: string | null }) => sectionId === "all"
    || sectionId === "none" && (!item.sectionId || !validSections.has(item.sectionId))
    || item.sectionId === sectionId;
  const visibleEntries = tab === "wrong" ? entries : entries.filter(inSection);
  const visibleCards = cards.filter(inSection);
  const dueEntries = visibleEntries.filter((entry) => entry.status === "active" && daysUntil(entry.nextReview) <= 0);
  const upcomingEntries = visibleEntries.filter((entry) => entry.status === "active" && daysUntil(entry.nextReview) > 0);
  const masteredEntries = visibleEntries.filter((entry) => entry.status === "mastered");
  const dueCards = visibleCards.filter((card) => card.status === "active" && daysUntil(card.nextReview) <= 0);
  const upcomingCards = visibleCards.filter((card) => card.status === "active" && daysUntil(card.nextReview) > 0);
  const masteredCards = visibleCards.filter((card) => card.status === "mastered");
  const dueCount = dueEntries.length + dueCards.length;

  if (!pending && !notebook) return <div className="msc-empty">{notebooksCopy.notebook.missing}</div>;
  return (
    <div className={`msc-notebook-page${study ? " has-notebook-study" : ""}`}>
      <header className={`msc-notebook-page-header paper-book-header cover-${displayNotebookCover(notebook?.cover || "plain")}`}>
        <div className="msc-notebook-title-block">
          <button type="button" className="msc-btn msc-btn-icon" onClick={onBack} aria-label={notebooksCopy.notebook.back}><ArrowLeft size={18} /></button>
          {pending || !canManage ? <h1>{title}</h1> : <InlineRename value={title} ariaLabel={copy.bookName(title)} maxLength={30} onSave={onRename} renderValue={(value) => <h1>{value}</h1>} />}
          {!pending && notebook && <ActionMenu triggerAriaLabel={copy.bookMenu(title)} menuAriaLabel={copy.bookMenu(title)} items={[
            ...(study && onEditBrief ? [{ id: "brief", label: studyCopy.briefAction, onSelect: onEditBrief }] : []),
            ...(canManage ? [{ id: "sections", label: notebooksCopy.notebook.manageSections, icon: <Layers size={16} />, onSelect: onManageSections },
            { id: "cover", label: notebooksCopy.notebook.changeCover, icon: <Palette size={16} />, onSelect: () => onChangeCover(notebook.cover as NotebookCover) },
            { id: "delete", label: notebooksCopy.notebook.deleteNotebook, icon: <Trash2 size={16} />, danger: true, onSelect: onDelete }] : []),
          ]} />}
        </div>
        <span className="paper-meta">{copy.bookCount(entries.length, cards.length)}</span>
        {study?.canStudy && !pending && notebook && <button type="button" className="msc-btn msc-btn-secondary" onClick={onStudy}>{studyCopy.study}</button>}
        {canManage && dueCount > 0 && <button type="button" className="msc-btn msc-btn-primary" onClick={onOpenReview}>{notebooksCopy.notebook.startReview(dueCount)}</button>}
      </header>

      <div className="msc-notebook-tabs" role="tablist" aria-label={copy.contents}>
        {study && !pending && <button type="button" role="tab" aria-selected={tab === "conversations"} className={tab === "conversations" ? "is-active" : ""} onClick={() => onSelectTab("conversations")}>{studyCopy.conversations}</button>}
        <button type="button" role="tab" aria-selected={tab === "wrong"} className={tab === "wrong" ? "is-active" : ""} onClick={() => onSelectTab("wrong")}>{notebooksCopy.notebook.wrongTab}</button>
        <button type="button" role="tab" aria-selected={tab === "cards"} className={tab === "cards" ? "is-active" : ""} onClick={() => onSelectTab("cards")}>{notebooksCopy.notebook.cardsTab}</button>
        {study && !pending && <button type="button" role="tab" aria-selected={tab === "materials"} className={tab === "materials" ? "is-active" : ""} onClick={() => onSelectTab("materials")}>{studyCopy.materials}</button>}
      </div>

      {tab === "cards" && <div className="msc-notebook-sections" aria-label={copy.chapterFilter}>
        <button type="button" className={sectionId === "all" ? "is-active" : ""} onClick={() => setSectionId("all")}>{notebooksCopy.notebook.allSections}</button>
        {sections.map((section) => <button key={section.id} type="button" className={sectionId === section.id ? "is-active" : ""} onClick={() => setSectionId(section.id)}>{section.name}</button>)}
        <button type="button" className={sectionId === "none" ? "is-active" : ""} onClick={() => setSectionId("none")}>{notebooksCopy.notebook.noSection}</button>
      </div>}

      {tab === "conversations" && study ? conversations : tab === "materials" && study
        ? study.materials?.(notebook!.id) || <p className="msc-empty">{studyCopy.materialsPending}</p>
        : tab === "wrong" ? canUseWrongBook ? (
        <WrongBookRoute {...wrongBookProps} motionScope={notebook?.id || "pending"} notebookSections={sections} subjectViewAll activeList={[...dueEntries, ...upcomingEntries]} dueList={dueEntries} upcomingList={upcomingEntries} masteredList={masteredEntries} />
      ) : <div className="msc-empty">{notebooksCopy.notebook.upgradeWrong}</div> : canUseCards ? (
        <CardsRoute {...cardsProps} motionScope={`${notebook?.id || "pending"}|${sectionId}`} subjectViewAll subjectLabel="" dueCardCount={dueCards.length} dueCards={dueCards} upcomingCards={upcomingCards} masteredCards={masteredCards} />
      ) : <div className="msc-empty">{notebooksCopy.notebook.upgradeCards}</div>}
    </div>
  );
}
