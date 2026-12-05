import useMotionItems from "../ui/useMotionItems.ts";
import MotionRow from "../ui/MotionRow.tsx";
import CardGenerator, { type Entry } from "./CardGenerator.tsx";
import { useState, type Dispatch, type SetStateAction } from "react";
import MathText from "../ui/MathText.tsx";
import Pagination from "../ui/Pagination.tsx";
import usePagedSection from "../ui/usePagedSection.ts";
import { Layers, Trash2 } from "lucide-react";
import ActionMenu from "../ui/ActionMenu.tsx";
import { notebooksCopy } from "../copy/notebooks.ts";
import SearchBox from "../SearchBox.tsx";
import { matchesSearchQuery } from "../search.ts";
import type { materializeCards } from "../../shared/cardGeneration.ts";
import "./flashcards.css";
import { displayTerm } from "../i18n/terms.ts";
import { flashcardsCopy } from "../copy/flashcards.ts";
import { reviewCardExperienceEnabled } from "../review/reviewCardFeature.ts";
import { reviewCardsCopy } from "../copy/reviewCards.ts";

// 跟错题本一样按段分页。卡片比错题条目小、桌面端是多列网格，所以每页放得多一些。
const FLASHCARD_PAGE_SIZE = 12;

// SM-2 复习卡片由 App 组装，字段比这里列的多（easiness/repetition/status 等）；
// 本页只读下面几项，索引签名避免和 App 里的具体形状绑死。
interface Flashcard {
  id: string;
  front: string;
  back: string;
  subject: string;
  chapter: string;
  nextReview: string;
  interval: number;
  [key: string]: unknown;
}

interface FlashcardsPageProps {
  selectedSourceEntries?: Entry[];
  onChooseCardSources: () => void;
  allFree?: boolean;
  paid?: boolean;
  onSaveGenerated: (cards: ReturnType<typeof materializeCards>) => Promise<boolean | null>;
  onUsageChange: () => unknown;
  dueCardCount?: number;
  subjectLabel?: string;
  subjectViewAll?: boolean;
  motionScope?: string;
  showAddCard: boolean;
  setShowAddCard: Dispatch<SetStateAction<boolean>>;
  cardSubject: string;
  setCardSubject: Dispatch<SetStateAction<string>>;
  cardChapter: string;
  setCardChapter: Dispatch<SetStateAction<string>>;
  cardFront: string;
  setCardFront: Dispatch<SetStateAction<string>>;
  cardBack: string;
  setCardBack: Dispatch<SetStateAction<string>>;
  FLASHCARD_SUBJECTS: string[];
  addFlashcard: () => void;
  dueCards: Flashcard[];
  upcomingCards: Flashcard[];
  revealedIds: string[];
  toggleReveal: (id: string) => void;
  updateCardReview: (id: string, grade: number) => void;
  deleteFlashcard: (id: string) => void;
  daysUntil: (dateISO: string) => number;
  formatShort: (dateISO: string) => string;
  masteredCards: Flashcard[];
  onOpenReview?: () => void;
  onMoveCard?: (id: string) => void;
}

export default function FlashcardsPage({
  selectedSourceEntries = [], onChooseCardSources,
  allFree = false, paid = false, onSaveGenerated, onUsageChange,
  dueCardCount,
  subjectLabel = "",
  subjectViewAll = false,
  motionScope = "global",
  showAddCard,
  setShowAddCard,
  cardSubject,
  setCardSubject,
  FLASHCARD_SUBJECTS,
  cardChapter,
  setCardChapter,
  cardFront,
  setCardFront,
  cardBack,
  setCardBack,
  addFlashcard,
  dueCards,
  upcomingCards,
  revealedIds,
  toggleReveal,
  updateCardReview,
  deleteFlashcard,
  daysUntil,
  formatShort,
  masteredCards,
  onMoveCard,
  onOpenReview,
}: FlashcardsPageProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const hasSearchQuery = searchQuery.trim().length > 0;
  const matchesCard = (card: Flashcard) => matchesSearchQuery([
    card.front,
    card.back,
    card.subject,
    card.chapter,
    card.createdAt,
    card.updatedAt,
    card.nextReview,
    card.nextReview ? formatShort(card.nextReview) : "",
  ], searchQuery);
  const visibleDueCards = dueCards.filter(matchesCard);
  const visibleUpcomingCards = upcomingCards.filter(matchesCard);
  const visibleCardCount = visibleDueCards.length + visibleUpcomingCards.length;
  const visibleDueCardCount = hasSearchQuery ? visibleDueCards.length : dueCardCount;
  const resetKey = `${subjectLabel}|${searchQuery.trim()}`;
  const duePage = usePagedSection(visibleDueCards, FLASHCARD_PAGE_SIZE, resetKey);
  const upcomingPage = usePagedSection(
    visibleUpcomingCards,
    FLASHCARD_PAGE_SIZE,
    resetKey,
  );

  const motionDue = useMotionItems(duePage.items, `${motionScope}|${resetKey}|${duePage.page}`);
  const motionUpcoming = useMotionItems(upcomingPage.items, `${motionScope}|${resetKey}|${upcomingPage.page}`);

  return (
    <div className="msc-flashcards-page">
      <CardGenerator
        selectedEntries={selectedSourceEntries}
        onChooseSources={onChooseCardSources}
        allFree={allFree}
        paid={paid}
        onSave={onSaveGenerated}
        onUsageChange={onUsageChange}
      />
      <SearchBox
        id="flashcards-search-input"
        label={flashcardsCopy.searchLabel}
        value={searchQuery}
        onChange={(event) => setSearchQuery(event.target.value)}
        onClear={() => setSearchQuery("")}
        placeholder={flashcardsCopy.searchPlaceholder}
        hint={flashcardsCopy.searchHint}
        resultText={hasSearchQuery ? flashcardsCopy.searchResults(visibleCardCount) : ""}
      />
      <div className="msc-flashcards-heading">
        <p className="msc-label">{flashcardsCopy.heading(displayTerm(subjectLabel), visibleDueCardCount ?? 0)}</p>
        <div className="community-actions">
          {reviewCardExperienceEnabled && onOpenReview && dueCards.length > 0 && <button type="button" className="msc-btn msc-btn-primary msc-btn-sm" onClick={onOpenReview}>{reviewCardsCopy.fromShelf}</button>}
          <button className="msc-btn msc-btn-ghost msc-btn-sm" onClick={() => setShowAddCard((v) => !v)}>
            {flashcardsCopy.addCard}
          </button>
        </div>
      </div>

      {showAddCard && (
        <div className="msc-flashcards-add">
          <div className="msc-flashcards-add-fields">
            <select
              className="msc-input"
              value={cardSubject}
              onChange={(e) => setCardSubject(e.target.value)}
            >
              {FLASHCARD_SUBJECTS.map((s) => (
                <option key={s} value={s}>{displayTerm(s)}</option>
              ))}
            </select>
            <input
              className="msc-input"
              placeholder={flashcardsCopy.chapterPlaceholder}
              value={cardChapter}
              onChange={(e) => setCardChapter(e.target.value)}
            />
          </div>
          <textarea
            className="msc-textarea"
            rows={2}
            placeholder={flashcardsCopy.frontPlaceholder}
            value={cardFront}
            onChange={(e) => setCardFront(e.target.value)}
          />
          <textarea
            className="msc-textarea"
            rows={2}
            placeholder={flashcardsCopy.backPlaceholder}
            value={cardBack}
            onChange={(e) => setCardBack(e.target.value)}
          />
          <div className="msc-flashcards-add-actions">
            <button
              className="msc-btn msc-btn-primary msc-btn-sm"
              disabled={!cardFront.trim() || !cardBack.trim()}
              onClick={addFlashcard}
            >
              {flashcardsCopy.add}
            </button>
          </div>
        </div>
      )}

      {dueCards.length === 0 && upcomingCards.length === 0 ? (
        <p className="msc-empty">
          {hasSearchQuery
            ? flashcardsCopy.noMatch
            : flashcardsCopy.empty(subjectViewAll ? "" : displayTerm(subjectLabel))}
        </p>
      ) : hasSearchQuery && visibleCardCount === 0 ? (
        <p className="msc-empty">{flashcardsCopy.noMatch}</p>
      ) : null}
        <>
          {motionDue.length > 0 && (
            <section aria-label={flashcardsCopy.dueGroupLabel}>
              <p className="msc-meta msc-list-group-title">
                {flashcardsCopy.dueGroup(visibleDueCards.length)}
              </p>
              <div className="msc-flashcard-grid">
          {motionDue.map(({item:c,present}) => {
            const revealed = revealedIds.includes(c.id);
            return (
              <MotionRow key={c.id} present={present}><div className="msc-entry due msc-flashcard">
                <span className="msc-stamp">{flashcardsCopy.dueStamp}</span>
                <span className="msc-tag msc-tag-chapter">{displayTerm(c.subject)}</span>
                <span className="msc-tag">{displayTerm(c.chapter)}</span>
                <div className="msc-flashcard-front"><MathText text={c.front} /></div>
                {!reviewCardExperienceEnabled && revealed && (
                  <div className="msc-flashcard-answer">
                    {flashcardsCopy.answerLabel}<MathText text={c.back} />
                  </div>
                )}
                <div className="msc-flashcard-actions">
                  {reviewCardExperienceEnabled ? null : !revealed ? (
                    <button className="msc-btn msc-btn-secondary msc-btn-sm" onClick={() => toggleReveal(c.id)}>
                      {flashcardsCopy.reveal}
                    </button>
                  ) : (
                    <>
                      <button className="msc-btn msc-btn-blue msc-btn-sm" onClick={() => updateCardReview(c.id, 5)}>
                        {flashcardsCopy.gradeEasy}
                      </button>
                      <button className="msc-btn msc-btn-ghost msc-btn-sm" onClick={() => updateCardReview(c.id, 3)}>
                        {flashcardsCopy.gradeHard}
                      </button>
                      <button className="msc-btn msc-btn-red msc-btn-sm" onClick={() => updateCardReview(c.id, 0)}>
                        {flashcardsCopy.gradeAgain}
                      </button>
                    </>
                  )}
                  <ActionMenu triggerAriaLabel={notebooksCopy.actionMenu.cardMenuTrigger} menuAriaLabel={notebooksCopy.actionMenu.cardMenuLabel} items={[
                    { id: "move", label: notebooksCopy.notebook.moveTo, icon: <Layers size={16} />, disabled: !onMoveCard, onSelect: () => onMoveCard?.(c.id) },
                    { id: "delete", label: notebooksCopy.notebook.deleteEntry, icon: <Trash2 size={16} />, danger: true, onSelect: () => deleteFlashcard(c.id) },
                  ]} />
                </div>
              </div></MotionRow>
            );
          })}
              </div>
              <Pagination
                label={flashcardsCopy.duePager}
                idPrefix="flashcards-due"
                page={duePage.page}
                pageCount={duePage.pageCount}
                onChange={duePage.setPage}
              />
            </section>
          )}
          {motionUpcoming.length > 0 && (
            <section aria-label={flashcardsCopy.upcomingGroupLabel}>
              <p className="msc-meta msc-list-group-title">
                {flashcardsCopy.upcomingGroup(visibleUpcomingCards.length)}
              </p>
              <div className="msc-flashcard-grid">
          {motionUpcoming.map(({item:c,present}) => (
            <MotionRow key={c.id} present={present}><div className="msc-entry msc-flashcard">
              <span className="msc-tag msc-tag-chapter">{displayTerm(c.subject)}</span>
              <span className="msc-tag">{displayTerm(c.chapter)}</span>
              <div className="msc-flashcard-front"><MathText text={c.front} /></div>
              <div className="msc-meta">
                {flashcardsCopy.upcomingMeta(daysUntil(c.nextReview), formatShort(c.nextReview), Number(c.interval) || 0)}
              </div>
              <div className="msc-flashcard-actions">
                <ActionMenu triggerAriaLabel={notebooksCopy.actionMenu.cardMenuTrigger} menuAriaLabel={notebooksCopy.actionMenu.cardMenuLabel} items={[
                  { id: "move", label: notebooksCopy.notebook.moveTo, icon: <Layers size={16} />, disabled: !onMoveCard, onSelect: () => onMoveCard?.(c.id) },
                  { id: "delete", label: notebooksCopy.notebook.deleteEntry, icon: <Trash2 size={16} />, danger: true, onSelect: () => deleteFlashcard(c.id) },
                ]} />
              </div>
            </div></MotionRow>
          ))}
              </div>
              <Pagination
                label={flashcardsCopy.upcomingPager}
                idPrefix="flashcards-upcoming"
                page={upcomingPage.page}
                pageCount={upcomingPage.pageCount}
                onChange={upcomingPage.setPage}
              />
            </section>
          )}
        </>

      {masteredCards.length > 0 && (
        <p className="msc-flashcards-mastered">
          {flashcardsCopy.mastered(masteredCards.length)}
        </p>
      )}
    </div>
  );
}
