import useMotionItems from "../ui/useMotionItems.ts";
import MotionRow from "../ui/MotionRow.tsx";
import Presence from "../ui/Presence.tsx";
import { paperLibraryCopy as copy } from "../copy/paperLibrary.ts";
import PencilFrame from "../ui/PencilFrame.tsx";
import { useMemo, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Palette, Pencil, Search, Trash2, X } from "lucide-react";
import ActionMenu from "../ui/ActionMenu.tsx";
import { notebooksCopy } from "../copy/notebooks.ts";
import { type Notebook, type NotebookCover as NotebookCoverValue } from "./notebookModel.ts";
import NotebookCover from "./NotebookCover.tsx";
import NotebookEditor from "./NotebookEditor.tsx";
import ShelfReviewLists, { type ShelfReviewListsProps } from "./ShelfReviewLists.tsx";
import "./notebooks.css";
import { intlLocale } from "../i18n/locale.ts";

type ShelfContent = {
  id: string;
  notebookId?: string;
  problem?: string;
  title?: string;
  front?: string;
  back?: string;
  status?: string;
  nextReview?: unknown;
  [key: string]: unknown;
};

// 常用书本只是建书时的默认书名（用户随时能改），跟随界面语言。
const COMMON_BOOKS: readonly string[] = notebooksCopy.shelf.commonBooks;

export default function NotebookShelfPage({
  notebooks,
  entries,
  cards,
  daysUntil,
  onOpenNotebook,
  onOpenReview,
  onCreate,
  onRename,
  onChangeCover,
  onReorder,
  onDelete,
  canManage = true,
  upgradeContent,
  reviewLists,
}: {
  notebooks: Notebook[];
  entries: ShelfContent[];
  cards: ShelfContent[];
  daysUntil: (value: any) => number;
  onOpenNotebook: (id: string, options?: { tab?: "wrong" | "cards"; focus?: string }) => void;
  onOpenReview: () => void;
  onCreate: (name: string, cover?: NotebookCoverValue) => Notebook | null;
  onRename: (id: string, name: string) => boolean;
  onChangeCover: (id: string, cover: NotebookCoverValue) => boolean;
  onReorder: (id: string, direction: -1 | 1) => boolean;
  onDelete: (id: string) => void;
  canManage?: boolean;
  upgradeContent?: ReactNode;
  /** F19 R3: "Due for review" and "Mastered" (view and delete only; the review runs in the teacher conversation). */
  reviewLists?: ShelfReviewListsProps;
}) {
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<Notebook | "new" | null>(null);
  const [selectedCommon, setSelectedCommon] = useState<string[]>([]);
  const ordered = [...notebooks].sort((a, b) => a.sortOrder - b.sortOrder);
  const motionBooks = useMotionItems(ordered, "shelf");
  const knownIds = new Set(notebooks.map((book) => book.id));
  const pendingEntries = entries.filter((entry) => !entry.notebookId || !knownIds.has(entry.notebookId));
  const pendingCards = cards.filter((card) => !card.notebookId || !knownIds.has(card.notebookId));
  const normalized = query.trim().toLocaleLowerCase(intlLocale());
  const results = useMemo(() => {
    if (!normalized) return [];
    const bookName = (id?: string) => notebooks.find((book) => book.id === id)?.name || notebooksCopy.shelf.pending;
    return [
      ...entries.filter((entry) => [entry.problem, entry.title].some((value) => String(value || "").toLocaleLowerCase(intlLocale()).includes(normalized)))
        .map((entry) => ({ id: entry.id, notebookId: entry.notebookId || "pending", kind: "wrong" as const, label: String(entry.title || entry.problem || notebooksCopy.shelf.wrongFallback), book: bookName(entry.notebookId) })),
      ...cards.filter((card) => [card.front, card.back].some((value) => String(value || "").toLocaleLowerCase(intlLocale()).includes(normalized)))
        .map((card) => ({ id: card.id, notebookId: card.notebookId || "pending", kind: "cards" as const, label: String(card.front || notebooksCopy.shelf.cardFallback), book: bookName(card.notebookId) })),
    ];
  }, [cards, entries, normalized, notebooks]);

  const countsFor = (id: string) => {
    const wrong = entries.filter((entry) => entry.notebookId === id);
    const bookCards = cards.filter((card) => card.notebookId === id);
    const due = [...wrong, ...bookCards].filter((item) => item.status === "active" && daysUntil(item.nextReview) <= 0).length;
    return { wrong: wrong.length, cards: bookCards.length, due };
  };

  const createCommon = () => {
    if (!canManage) return;
    selectedCommon.forEach((name) => onCreate(name));
    setSelectedCommon([]);
  };

  const shelfEmpty = ordered.length === 0 && pendingEntries.length === 0 && pendingCards.length === 0;
  return (
    <div className="msc-notebook-shelf-page">
      <header className="msc-notebook-page-header">
        <div><h1>{notebooksCopy.shelf.title}</h1>{shelfEmpty && <p>{notebooksCopy.shelf.emptyDescription}</p>}</div>
        {canManage && <div className="msc-notebook-header-actions">
          <button type="button" className="msc-btn msc-btn-secondary" onClick={onOpenReview}>{notebooksCopy.shelf.unifiedReview}</button>
          <button type="button" className="msc-btn msc-btn-secondary" onClick={() => setEditing("new")}>{notebooksCopy.shelf.newNotebook}</button>
        </div>}
      </header>

      {/* 书架还完全空着时不给搜索框：没有可搜的东西，先把注意力留给下面的「先建几本」 */}
      {(query || !shelfEmpty) && <div className="msc-shelf-search">
        <label className="msc-visually-hidden" htmlFor="notebook-shelf-search">{notebooksCopy.shelf.searchLabel}</label>
        <Search size={18} aria-hidden="true" />
        <input
          id="notebook-shelf-search"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={notebooksCopy.shelf.searchPlaceholder}
          aria-describedby="notebook-shelf-search-hint notebook-shelf-search-result"
        />
        {query ? (
          <button type="button" onClick={() => setQuery("")} aria-label={notebooksCopy.shelf.clearSearch}><X size={17} aria-hidden="true" /></button>
        ) : null}
        <span id="notebook-shelf-search-hint" className="msc-visually-hidden">{notebooksCopy.shelf.searchHint}</span>
        <span id="notebook-shelf-search-result" className="msc-visually-hidden" aria-live="polite">
          {normalized ? notebooksCopy.shelf.searchResults(results.length) : ""}
        </span>
      </div>}

      {normalized ? (
        <div className="msc-shelf-results" aria-live="polite">
          {results.length ? results.map((result) => (
            <button key={`${result.kind}-${result.id}`} type="button" onClick={() => onOpenNotebook(result.notebookId, { tab: result.kind, focus: result.id })}>
              <span>{result.label}</span><small>{notebooksCopy.shelf.locatedIn(result.book)}</small>
            </button>
          )) : <p className="msc-empty">{notebooksCopy.shelf.noSearchResults}</p>}
        </div>
      ) : (<>{shelfEmpty && (
        <section className="msc-shelf-empty">
          <h2>{notebooksCopy.shelf.emptyTitle}</h2>
          {canManage ? <><h3>{notebooksCopy.shelf.commonTitle}</h3>
          <div className="msc-common-books">
            {COMMON_BOOKS.map((name) => (
              <label key={name}><input type="checkbox" checked={selectedCommon.includes(name)} onChange={(event) => setSelectedCommon((current) => event.target.checked ? [...current, name] : current.filter((item) => item !== name))} />{name}</label>
            ))}
          </div>
          <div className="msc-shelf-empty-actions">
            <button type="button" className="msc-btn msc-btn-secondary" disabled={!selectedCommon.length} onClick={createCommon}>{selectedCommon.length ? notebooksCopy.shelf.createSelected(selectedCommon.length) : notebooksCopy.shelf.createPick}</button>
            <button type="button" className="msc-btn msc-btn-text" onClick={() => setEditing("new")}>{notebooksCopy.shelf.createCustom}</button>
          </div></> : upgradeContent}
        </section>
      )}
        <div className="msc-notebook-grid">
          {motionBooks.map(({item: book, present}, index) => {
            const counts = countsFor(book.id);
            return <MotionRow key={book.id} present={present}><NotebookCover notebook={book} wrongCount={counts.wrong} cardCount={counts.cards} dueCount={counts.due} onOpen={() => onOpenNotebook(book.id)} actions={canManage ? (
              <ActionMenu
                triggerAriaLabel={notebooksCopy.shelf.moreActions(book.name)}
                menuAriaLabel={notebooksCopy.shelf.bookActions(book.name)}
                title={book.name}
                items={[
                  { id: "rename", label: notebooksCopy.actionMenu.rename, icon: <Pencil size={16} />, onSelect: () => setEditing(book) },
                  { id: "cover", label: notebooksCopy.notebook.changeCover, icon: <Palette size={16} />, onSelect: () => setEditing(book) },
                  { id: "up", label: notebooksCopy.notebook.moveUp, icon: <ArrowUp size={16} />, disabled: index === 0, onSelect: () => onReorder(book.id, -1) },
                  { id: "down", label: notebooksCopy.notebook.moveDown, icon: <ArrowDown size={16} />, disabled: index === ordered.length - 1, onSelect: () => onReorder(book.id, 1) },
                  { id: "delete", label: notebooksCopy.notebook.deleteNotebook, icon: <Trash2 size={16} />, danger: true, onSelect: () => onDelete(book.id) },
                ]}
              />
            ) : null} /></MotionRow>;
          })}

        </div></>
      )}

      {!normalized && canManage && (pendingEntries.length > 0 || pendingCards.length > 0) && <div className="paper-pending-stack paper-sheet"><PencilFrame />
        <strong>{notebooksCopy.shelf.pending}</strong><span>{pendingEntries.length > 0 ? copy.pending(pendingEntries.length) : copy.pendingCards(pendingCards.length)}</span>
        <button type="button" className="msc-btn msc-btn-text" onClick={() => onOpenNotebook("pending", { tab: pendingEntries.length ? "wrong" : "cards" })}>{copy.organize}</button>
      </div>}

      {!normalized && canManage && reviewLists && <ShelfReviewLists {...reviewLists} />}

      <Presence>{canManage && editing && (
        <NotebookEditor
          notebook={editing === "new" ? null : editing}
          existingNames={notebooks.map((book) => book.name)}
          onCancel={() => setEditing(null)}
          onSave={(name, cover) => {
            if (!canManage) return;
            if (editing === "new") onCreate(name, cover);
            else {
              onRename(editing.id, name);
              onChangeCover(editing.id, cover);
            }
            setEditing(null);
          }}
        />
      )}</Presence>
    </div>
  );
}
