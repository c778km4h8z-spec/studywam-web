import useMotionItems from "../ui/useMotionItems.ts";
import MotionRow from "../ui/MotionRow.tsx";
import NotebookChapterList from "../notebooks/NotebookChapterList.tsx";
import { paperLibraryCopy as paperCopy } from "../copy/paperLibrary.ts";
import { useEffect, useRef, useState } from "react";
import type { ComponentType } from "react";
import SearchBox from "../SearchBox.tsx";
import Pagination from "../ui/Pagination.tsx";
import PracticeGenerator from "./PracticeGenerator.tsx";
import { MAX_SOURCE_WRONG_BOOK_ENTRIES } from "../../shared/practiceGeneration.ts";
import { MAX_CARD_SOURCES } from "../../shared/cardGeneration.ts";
import usePagedSection from "../ui/usePagedSection.ts";
import { matchesSearchQuery } from "../search.ts";
import WrongBookNewImagePicker from "./WrongBookNewImagePicker.tsx";
import type { PracticeJob, PracticeQuestion, PracticeSourceEntry } from "./practiceJobs.ts";
import { notebooksCopy } from "../copy/notebooks.ts";
import { Trash2 } from "lucide-react";
import ActionMenu from "../ui/ActionMenu.tsx";
import { displayTerm } from "../i18n/terms.ts";
import { wrongBookCopy } from "../copy/wrongBook.ts";
import { uiCopy } from "../copy/ui.ts";

// 三段（待复习 / 未到复习时间 / 已掌握）各自分页：它们是三种不同的处理
// 意图，混在一条流里分页会让“今天该做的”被翻到第二页去。
const WRONG_BOOK_PAGE_SIZE = 10;

// 错题条目的字段由本地存储 / 云端解析决定，本页只列出渲染真正读到的那几项；
// 其余字段（图片状态、卡点、云同步标记等）按索引签名放开，和别的页面同一种收法。
interface WrongBookEntry {
  id: string;
  problem?: string;
  chapter?: string;
  chapterDetail?: string;
  category?: string;
  categoryDetail?: string;
  title?: string;
  subject?: string;
  reviewCount?: number;
  repetition?: number;
  interval?: number;
  imageIds?: string[];
  imageId?: string | null;
  // 日期字段可能是 number 时间戳、ISO 字符串或 Date，这里只负责透传给 formatShort / daysUntil。
  dateAdded?: unknown;
  nextReview?: unknown;
  [key: string]: unknown;
}

interface SubjectInfo {
  label: string;
  baseChapters?: string[];
}

// WrongBookEntryCard 目前还定义在 App.jsx 里，由 App 作为依赖注入进来；
// 这里按本页传出去的出口列字段，不约束 App 内部的渲染实现。
interface WrongBookEntryCardProps {
  entry: WrongBookEntry;
  due?: boolean;
  meta?: string;
  chapters: string[];
  subjectKey: string;
  onAddTopic: (subjectKey: string) => string | null;
  editing?: boolean;
  contentEditing?: boolean;
  onRedo: () => void;
  onExplain?: () => void;
  onEdit: () => void;
  onEditContent: () => void;
  onMove?: () => void;
  subjectLabel?: string;
  sectionLabel?: string;
  showSubject?: boolean;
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
  [key: string]: unknown;
}

interface WrongBookPageProps {
  SUBJECTS: Record<string, SubjectInfo>;
  subject: string;
  subjectViewAll?: boolean;
  motionScope?: string;
  focusEntryId?: string;
  activeList: WrongBookEntry[];
  masteredList: WrongBookEntry[];
  showQuickAdd: boolean;
  // 三个局部状态 setter 既可能收到具体值，也可能收到 updater 函数，本页两种用法都有，
  // 所以签名按 React state action 的最宽形状收。
  setShowQuickAdd: (next: boolean | ((current: boolean) => boolean)) => void;
  quickProblem: string;
  setQuickProblem: (next: string) => void;
  quickChapter: string;
  setQuickChapter: (next: string) => void;
  addCustomChapter: (subjectKey: string) => string | null;
  allChapters: string[];
  quickCategory: string;
  setQuickCategory: (next: string) => void;
  CATEGORIES: string[];
  UNFILLED_REASON: string;
  addEntry: (
    problem: string,
    chapter: string,
    category: string,
    subjectKey: string,
    files: File[],
    placement?: { sectionId?: string | null },
  ) => Promise<unknown>;
  dueList: WrongBookEntry[];
  upcomingList: WrongBookEntry[];
  classificationEditorEntryId: string | null;
  contentEditorEntryId: string | null;
  chaptersFor: (subjectKey: string) => string[];
  openForRedo: (entry: unknown) => void | Promise<void>;
  setClassificationEditorEntryId: (
    next: string | null | ((current: string | null) => string | null),
  ) => void;
  setContentEditorEntryId: (
    next: string | null | ((current: string | null) => string | null),
  ) => void;
  deleteEntry: (entryId: string) => void | Promise<boolean>;
  saveClassification: (entryId: string, updates: unknown) => void;
  saveWrongBookContent: (entryId: string, changes: unknown) => void | Promise<void>;
  renameWrongBookEntry: (entryId: string, title: string) => void;
  canEditWrongBookImages: boolean;
  loadWrongBookImage: (imageId: string) => Promise<unknown>;
  formatShort: (value: unknown) => string;
  daysUntil: (value: unknown) => number;
  WrongBookEntryCard: ComponentType<WrongBookEntryCardProps>;
  allFree?: boolean;
  paid?: boolean;
  onStartGeneratedQuestion: (question: PracticeQuestion) => void;
  // 和 PracticeGenerator 的出口签名保持一致：生成题落回错题本时带回新条目 id。
  onAddGeneratedQuestion: (payload: {
    question: PracticeQuestion;
    job: PracticeJob;
  }) => Promise<{ entryId?: string } | null | undefined>;
  savedGeneratedQuestionIds?: string[];
  onUsageChange?: (() => unknown) | null;
  cardPickMode?: boolean;
  cardPickedIds?: string[];
  // 出题选题和学习卡片选题共用同一套切换逻辑：卡片侧传进来的是外部 state setter，
  // 本页只会用 updater 形式调用它，所以按 state action 的最宽形状收。
  onCardPickedIdsChange?: (next: string[] | ((current: string[]) => string[])) => void;
  onConfirmCardSelection?: () => void;
  onCancelCardSelection?: () => void;
  onOpenReview?: () => void;
  onOpenExplain?: (entry: unknown) => void;
  onSaveStuckPoint?: (entryId: string, text: string) => Promise<void> | void;
  onConfirmStuckPoint?: (entryId: string) => void;
  onClearStuckPoint?: (entryId: string) => void;
  notebookSections?: Array<{ id: string; name: string }>;
  onMoveEntry?: (entryId: string) => void;
  onMoveEntries?: (entryIds: string[]) => void;
  onGenerateCards?: (entryIds: string[]) => void;
  onDeleteEntries?: (entryIds: string[]) => void;
}

export default function WrongBookPage({
  SUBJECTS,
  subject,
  subjectViewAll = false,
  motionScope = "global",
  focusEntryId = "",
  activeList,
  masteredList,
  showQuickAdd,
  setShowQuickAdd,
  quickProblem,
  setQuickProblem,
  quickChapter,
  setQuickChapter,
  addCustomChapter,
  allChapters,
  quickCategory,
  setQuickCategory,
  CATEGORIES,
  UNFILLED_REASON,
  addEntry,
  dueList,
  upcomingList,
  classificationEditorEntryId,
  contentEditorEntryId,
  chaptersFor,
  openForRedo,
  setClassificationEditorEntryId,
  setContentEditorEntryId,
  deleteEntry,
  saveClassification,
  saveWrongBookContent,
  renameWrongBookEntry,
  canEditWrongBookImages,
  loadWrongBookImage,
  formatShort,
  daysUntil,
  WrongBookEntryCard,
  allFree = false,
  paid = false,
  onStartGeneratedQuestion,
  onAddGeneratedQuestion,
  savedGeneratedQuestionIds = [],
  onUsageChange,
  cardPickMode = false,
  cardPickedIds = [],
  onCardPickedIdsChange,
  onConfirmCardSelection,
  onCancelCardSelection,
  onOpenExplain,
  onSaveStuckPoint,
  onConfirmStuckPoint,
  onClearStuckPoint,
  notebookSections,
  onMoveEntry,
  onMoveEntries,
  onGenerateCards,
  onDeleteEntries,
}: WrongBookPageProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [quickImageFiles, setQuickImageFiles] = useState<File[]>([]);
  const [quickAddBusy, setQuickAddBusy] = useState(false);
  const [quickAddError, setQuickAddError] = useState("");
  const [quickSubjectKey, setQuickSubjectKey] = useState(subject);
  const [quickSectionId, setQuickSectionId] = useState("");
  // 「根据错题出题」的选题模式：按 id 记选中，跨分页、跨搜索都不会丢。
  const [pickMode, setPickMode] = useState(false);
  const [pickedIds, setPickedIds] = useState<string[]>([]);
  const [practiceOpen, setPracticeOpen] = useState(false);
  const practiceFlowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!practiceOpen) return;
    practiceFlowRef.current?.scrollIntoView({ block: "start" });
    practiceFlowRef.current?.focus({ preventScroll: true });
  }, [practiceOpen]);
  const hasSearchQuery = searchQuery.trim().length > 0;
  const matchesEntry = (entry: WrongBookEntry): boolean => matchesSearchQuery([
    entry.problem,
    entry.chapter,
    entry.chapterDetail,
    entry.category,
    entry.categoryDetail,
    entry.title,
    entry.dateAdded,
    entry.nextReview,
    entry.dateAdded ? formatShort(entry.dateAdded) : "",
    entry.nextReview ? formatShort(entry.nextReview) : "",
  ], searchQuery);
  const visibleDueList = dueList.filter(matchesEntry);
  const visibleUpcomingList = upcomingList.filter(matchesEntry);
  const visibleMasteredList = masteredList.filter(matchesEntry);
  const visibleEntryCount = visibleDueList.length + visibleUpcomingList.length + visibleMasteredList.length;

  // 换科目（含切换"全部"视图）时清空选择：跨科目一起出题没有意义，AI 也拿不到统一的学科语境。
  useEffect(() => {
    setPickedIds([]);
    setPracticeOpen(false);
    setQuickImageFiles([]);
    setQuickAddError("");
  }, [subject, subjectViewAll]);

  useEffect(() => {
    if (!canEditWrongBookImages) setQuickImageFiles([]);
  }, [canEditWrongBookImages]);

  const allEntries = [...dueList, ...upcomingList, ...masteredList];
  const availableEntryKey = allEntries.map((entry) => entry.id).join("\u001f");
  useEffect(() => {
    const available = new Set(availableEntryKey.split("\u001f").filter(Boolean));
    setPickedIds((current) => {
      const next = current.filter((id) => available.has(id));
      return next.length === current.length ? current : next;
    });
  }, [availableEntryKey]);
  const notebookMode = Array.isArray(notebookSections);
  const mixedSubjects = new Set(allEntries.map((entry) => entry.subject || subject)).size > 1;
  // .filter(Boolean) 在类型上收不掉 undefined，而 PracticeGenerator 只收
  // PracticeSourceEntry；这里在边界上收一次，不重建对象，保持引用 identity。
  const selectedEntries = pickedIds
    .map((id) => allEntries.find((entry) => entry.id === id))
    .filter(Boolean) as PracticeSourceEntry[];
  const selectedSubjects = new Set(
    pickedIds.map((id) => String(allEntries.find((entry) => entry.id === id)?.subject || subject)),
  );
  const selectedPracticeSubject = selectedSubjects.size === 1 ? [...selectedSubjects][0] : subject;
  const practiceSubjectMismatch = selectedSubjects.size > 1;
  const visiblePickMode = cardPickMode || pickMode;
  const visiblePickedIds = cardPickMode ? cardPickedIds : pickedIds;
  const visiblePickLimit = cardPickMode ? MAX_CARD_SOURCES : Number.POSITIVE_INFINITY;
  const selectionFull = visiblePickedIds.length >= visiblePickLimit;
  const togglePick = (id: string): void =>
    (cardPickMode ? onCardPickedIdsChange : setPickedIds)?.((current) =>
      current.includes(id)
        ? current.filter((value) => value !== id)
        : current.length >= visiblePickLimit
          ? current
          : [...current, id],
    );

  const resetKey = `${subjectViewAll ? "all" : subject}|${searchQuery.trim()}`;
  const duePage = usePagedSection(visibleDueList, WRONG_BOOK_PAGE_SIZE, resetKey);
  const upcomingPage = usePagedSection(
    visibleUpcomingList,
    WRONG_BOOK_PAGE_SIZE,
    resetKey,
  );
  const masteredPage = usePagedSection(
    visibleMasteredList,
    WRONG_BOOK_PAGE_SIZE,
    resetKey,
  );

  const motionDue = useMotionItems(duePage.items, `${motionScope}|${resetKey}|${duePage.page}`);
  const motionUpcoming = useMotionItems(upcomingPage.items, `${motionScope}|${resetKey}|${upcomingPage.page}`);
  const motionMastered = useMotionItems(masteredPage.items, `${motionScope}|${resetKey}|${masteredPage.page}`);

  useEffect(() => {
    if (!focusEntryId) return;
    const groups = [
      { items: visibleDueList, page: duePage, size: WRONG_BOOK_PAGE_SIZE },
      { items: visibleUpcomingList, page: upcomingPage, size: WRONG_BOOK_PAGE_SIZE },
      { items: visibleMasteredList, page: masteredPage, size: WRONG_BOOK_PAGE_SIZE },
    ];
    const group = groups.find(({ items }) => items.some((entry) => entry.id === focusEntryId));
    if (!group) return;
    const index = group.items.findIndex((entry) => entry.id === focusEntryId);
    group.page.setPage(Math.floor(index / group.size) + 1);
  }, [focusEntryId, visibleDueList, visibleMasteredList, visibleUpcomingList]);

  useEffect(() => {
    if (!focusEntryId || typeof window === "undefined") return undefined;
    const frame = window.requestAnimationFrame(() => {
      const target = document.getElementById(`wrong-book-entry-${focusEntryId}`);
      if (target) {
        target.scrollIntoView({ block: "center", behavior: "smooth" });
        target.focus({ preventScroll: true });
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusEntryId, duePage.page, upcomingPage.page, masteredPage.page]);

  const renderEntryCard = (
    entry: WrongBookEntry,
    { due = false, meta }: { due?: boolean; meta?: string },
  ): React.ReactElement => {
    const card = (
      <WrongBookEntryCard
        key={entry.id}
        entry={entry}
        due={due}
        meta={meta}
        chapters={chaptersFor(entry.subject || subject)}
        subjectKey={entry.subject || subject}
        onAddTopic={addCustomChapter}
        editing={classificationEditorEntryId === entry.id}
        contentEditing={contentEditorEntryId === entry.id}
        onRedo={() => openForRedo(entry)}
        onExplain={onOpenExplain ? () => onOpenExplain(entry) : undefined}
        onEdit={() => {
          setContentEditorEntryId(null);
          setClassificationEditorEntryId(entry.id);
        }}
        onEditContent={() => {
          setClassificationEditorEntryId(null);
          setContentEditorEntryId((current) => current === entry.id ? null : entry.id);
        }}
        onMove={onMoveEntry ? () => onMoveEntry(entry.id) : undefined}
        showSubject={mixedSubjects}
        subjectLabel={SUBJECTS[entry.subject || subject]?.label || entry.subject || subject}
        sectionLabel={notebookSections?.find((section) => section.id === entry.sectionId)?.name}
        notebookSections={notebookSections}
        onSaveContent={(changes) => saveWrongBookContent(entry.id, changes)}
        onRename={(title) => renameWrongBookEntry(entry.id, title)}
        canEditImages={canEditWrongBookImages}
        loadImage={loadWrongBookImage}
        onDelete={() => deleteEntry(entry.id)}
        onSave={(updates) => saveClassification(entry.id, updates)}
        onCancel={() => setClassificationEditorEntryId(null)}
        onSaveStuckPoint={onSaveStuckPoint}
        onConfirmStuckPoint={onConfirmStuckPoint}
        onClearStuckPoint={onClearStuckPoint}
      />
    );
    if (!visiblePickMode) {
      return (
        <div
          key={entry.id}
          id={`wrong-book-entry-${entry.id}`}
          className="msc-wrongbook-focus-target"
          tabIndex={focusEntryId === entry.id ? -1 : undefined}
        >
          {card}
        </div>
      );
    }
    const picked = visiblePickedIds.includes(entry.id);
    return (
      <div
        className="msc-wrongbook-pick"
        key={entry.id}
        id={`wrong-book-entry-${entry.id}`}
        tabIndex={focusEntryId === entry.id ? -1 : undefined}
      >
        <div className="msc-wrongbook-pick-row">
          <input
            type="checkbox"
            id={`wrong-book-pick-${entry.id}`}
            checked={picked}
            disabled={!picked && selectionFull}
            onChange={() => togglePick(entry.id)}
          />
          <label className={notebookMode ? "msc-visually-hidden" : undefined} htmlFor={`wrong-book-pick-${entry.id}`}>
            {notebookMode ? notebooksCopy.notebook.selectEntry(String(entry.title || entry.problem || "")) : picked
              ? wrongBookCopy.pickPicked(cardPickMode)
              : selectionFull
                ? wrongBookCopy.pickFull(visiblePickLimit)
                : wrongBookCopy.pickThis(cardPickMode)}
          </label>
        </div>
        {card}
      </div>
    );
  };

  return (
    <div className={`msc-wrongbook-page${notebookMode && pickMode ? " has-notebook-selection" : ""}`}>
      {cardPickMode ? (
        <section className="community-panel msc-practice-panel">
          <div className="msc-practice-heading">
            <div>
              <h2>{wrongBookCopy.cardPickTitle}</h2>
              <p className="msc-meta">{wrongBookCopy.cardPickHint(MAX_CARD_SOURCES)}</p>
            </div>
            <div className="community-actions">
              <button
                type="button"
                className="msc-btn msc-btn-primary msc-btn-sm"
                disabled={cardPickedIds.length === 0}
                onClick={onConfirmCardSelection}
              >
                {wrongBookCopy.cardPickReturn(cardPickedIds.length)}
              </button>
              <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={onCancelCardSelection}>
                {uiCopy.cancel}
              </button>
            </div>
          </div>
        </section>
      ) : !notebookMode ? <PracticeGenerator
        subject={selectedPracticeSubject}
        subjectMismatch={practiceSubjectMismatch}
        pickMode={pickMode}
        onTogglePickMode={() => {
          setPickMode((value) => !value);
          setPickedIds([]);
        }}
        selectedEntries={selectedEntries}
        onClearSelection={() => setPickedIds([])}
        allFree={allFree}
        paid={paid}
        onStartQuestion={onStartGeneratedQuestion}
        onAddToWrongBook={onAddGeneratedQuestion}
        savedGeneratedQuestionIds={savedGeneratedQuestionIds}
        onUsageChange={onUsageChange}
      /> : null}
      <SearchBox
        id="wrong-book-search-input"
        variant={notebookMode ? "underline" : "default"}
        label={notebooksCopy.notebook.searchLabel}
        value={searchQuery}
        onChange={(event) => setSearchQuery(event.target.value)}
        onClear={() => setSearchQuery("")}
        placeholder={notebooksCopy.notebook.searchPlaceholder}
        hint={notebookMode ? undefined : wrongBookCopy.searchHint}
        resultText={hasSearchQuery ? notebooksCopy.notebook.searchResults(visibleEntryCount) : ""}
      />

      <div className="msc-wrongbook-layout">
        <section className="msc-wrongbook-list-pane" aria-label={wrongBookCopy.listLabel}>
          <div className="msc-wrongbook-list-heading">
            <div className="community-actions">
              <button className="msc-btn msc-btn-secondary msc-btn-sm" onClick={() => {
                if (showQuickAdd) {
                  setQuickImageFiles([]);
                  setQuickAddError("");
                }
                if (!showQuickAdd) {
                  setQuickSubjectKey(String(allEntries[0]?.subject || subject));
                  setQuickSectionId("");
                }
                setShowQuickAdd(!showQuickAdd);
              }}>
                {paperCopy.manual}
              </button>
              {notebookMode && !pickMode && <button type="button" className="msc-btn msc-btn-primary msc-btn-sm" onClick={() => { setPickMode(true); setPickedIds([]); }}>{paperCopy.practice}</button>}
              {notebookMode && <button type="button" className="msc-btn msc-btn-text msc-btn-sm" onClick={() => {
                setPickMode((value) => !value);
                setPickedIds([]);
                setPracticeOpen(false);
              }}>{pickMode ? notebooksCopy.notebook.finishSelection : notebooksCopy.notebook.multiSelect}</button>}
            </div>
          </div>

          {showQuickAdd && (
            <div className="msc-wrongbook-quick-add">
              <textarea
                className="msc-textarea"
                rows={2}
                placeholder={notebooksCopy.notebook.manualProblem}
                value={quickProblem}
                onChange={(e) => setQuickProblem(e.target.value)}
              />
              {canEditWrongBookImages && (
                <WrongBookNewImagePicker
                  files={quickImageFiles}
                  onChange={setQuickImageFiles}
                  disabled={quickAddBusy}
                />
              )}
              {quickAddError && <p className="msc-error-msg" role="status" aria-live="polite">{quickAddError}</p>}
              <div className="msc-wrongbook-quick-fields">
                {notebookMode ? <>
                  <label className="msc-notebook-field"><span>{notebooksCopy.notebook.optionalSection}</span><select
                    className="msc-input"
                    value={quickSectionId}
                    onChange={(event) => setQuickSectionId(event.target.value)}
                  >
                    <option value="">{notebooksCopy.notebook.noSection}</option>
                    {notebookSections.map((section) => <option key={section.id} value={section.id}>{section.name}</option>)}
                  </select></label>
                  <label className="msc-notebook-field"><span>{notebooksCopy.notebook.subject}</span><select
                    className="msc-input"
                    value={quickSubjectKey}
                    onChange={(event) => setQuickSubjectKey(event.target.value)}
                  >
                    {Object.entries(SUBJECTS).map(([key, info]) => <option key={key} value={key}>{displayTerm(info.label)}</option>)}
                  </select></label>
                </> : <><select
                  className="msc-input"
                  style={{ width: "auto" }}
                  value={quickChapter}
                  onChange={(e) => {
                    if (e.target.value === "__custom__") {
                      const name = addCustomChapter(subject);
                      if (name) setQuickChapter(name);
                      return;
                    }
                    setQuickChapter(e.target.value);
                  }}
                >
                  {allChapters.map((c) => (
                    <option key={c} value={c}>{displayTerm(c)}</option>
                  ))}
                  <option value="__custom__">{wrongBookCopy.addTypes}</option>
                </select>
                <select
                  className="msc-input"
                  style={{ width: "auto" }}
                  value={quickCategory}
                  onChange={(e) => setQuickCategory(e.target.value)}
                >
                  {[...CATEGORIES, UNFILLED_REASON].map((c) => (
                    <option key={c} value={c}>{displayTerm(c)}</option>
                  ))}
                </select></>}
                <button
                  className="msc-btn msc-btn-primary msc-btn-sm"
                  disabled={!quickProblem.trim() || quickAddBusy}
                  onClick={async () => {
                    setQuickAddBusy(true);
                    setQuickAddError("");
                    try {
                      const savedEntryId = await addEntry(
                        quickProblem,
                        notebookMode ? "" : quickChapter,
                        notebookMode ? "" : quickCategory,
                        notebookMode ? quickSubjectKey : subject,
                        quickImageFiles,
                        notebookMode ? { sectionId: quickSectionId || null } : undefined,
                      );
                      if (!savedEntryId) return;
                      setQuickProblem("");
                      setQuickImageFiles([]);
                      setShowQuickAdd(false);
                    } catch (error) {
                      // catch 到的值在 strict 模式下是 unknown；这里只读 message 这一个属性，
                      // 取不到就用兜底文案，和迁移前的 error?.message 行为一致。
                      setQuickAddError((error as { message?: string })?.message || notebooksCopy.notebook.manualSaveError);
                    } finally {
                      setQuickAddBusy(false);
                    }
                  }}
                >
                  {quickAddBusy ? notebooksCopy.notebook.savingManual : notebooksCopy.notebook.saveManual}
                </button>
              </div>
            </div>
          )}

          {activeList.length === 0 && masteredList.length === 0 ? (
            <p className="msc-empty">{wrongBookCopy.empty(subjectViewAll ? "" : displayTerm(SUBJECTS[subject].label))}</p>
          ) : hasSearchQuery && visibleEntryCount === 0 ? (
            <p className="msc-empty">{wrongBookCopy.noMatch}</p>
          ) : null}
          {notebookMode ? <NotebookChapterList sections={notebookSections!} items={[...visibleDueList, ...visibleUpcomingList, ...visibleMasteredList]} resetKey={`${motionScope}|${resetKey}`} focusId={focusEntryId || undefined} render={(entry) => renderEntryCard(entry, { due: entry.status !== "mastered" && daysUntil(entry.nextReview) <= 0, meta: entry.status === "mastered" ? notebooksCopy.notebook.mastered : daysUntil(entry.nextReview) <= 0 ? notebooksCopy.notebook.reviewToday : notebooksCopy.notebook.reviewIn(daysUntil(entry.nextReview)) })} /> : (
            <div className="msc-wrongbook-entries">
              {motionDue.length > 0 && (
                <section className="msc-wrongbook-group" aria-label={wrongBookCopy.dueGroupLabel}>
                  <p className="msc-meta msc-list-group-title">{wrongBookCopy.dueGroup(visibleDueList.length)}</p>
                  {motionDue.map(({item:e,present}) => <MotionRow key={e.id} present={present}>{renderEntryCard(e, {
                    due: true,
                    meta: notebooksCopy.notebook.reviewToday,
                  })}</MotionRow>)}
                  <Pagination
                    label={wrongBookCopy.duePager}
                    idPrefix="wrong-book-due"
                    page={duePage.page}
                    pageCount={duePage.pageCount}
                    onChange={duePage.setPage}
                  />
                </section>
              )}

              {motionUpcoming.length > 0 && (
                <section className="msc-wrongbook-group" aria-label={wrongBookCopy.upcomingGroupLabel}>
                  <p className="msc-meta msc-list-group-title">{wrongBookCopy.upcomingGroup(visibleUpcomingList.length)}</p>
                  {motionUpcoming.map(({item:e,present}) => <MotionRow key={e.id} present={present}>{renderEntryCard(e, {
                    meta: notebooksCopy.notebook.reviewIn(daysUntil(e.nextReview)),
                  })}</MotionRow>)}
                  <Pagination
                    label={wrongBookCopy.upcomingPager}
                    idPrefix="wrong-book-upcoming"
                    page={upcomingPage.page}
                    pageCount={upcomingPage.pageCount}
                    onChange={upcomingPage.setPage}
                  />
                </section>
              )}

              {motionMastered.length > 0 && (
                <section className="msc-wrongbook-group msc-wrongbook-mastered" aria-label={wrongBookCopy.masteredGroupLabel}>
                  <p className="msc-meta msc-list-group-title">{wrongBookCopy.masteredGroup(visibleMasteredList.length)}</p>
                  {motionMastered.map(({item:e,present}) => <MotionRow key={e.id} present={present}>{renderEntryCard(e, {
                    meta: notebooksCopy.notebook.mastered,
                  })}</MotionRow>)}
                  <Pagination
                    label={wrongBookCopy.masteredPager}
                    idPrefix="wrong-book-mastered"
                    page={masteredPage.page}
                    pageCount={masteredPage.pageCount}
                    onChange={masteredPage.setPage}
                  />
                </section>
              )}
            </div>
          )}
        </section>

      </div>

      {!cardPickMode && notebookMode && (
        <div ref={practiceFlowRef} tabIndex={-1} hidden={!practiceOpen} className="msc-notebook-practice-flow">
          <PracticeGenerator
            subject={selectedPracticeSubject}
            subjectMismatch={practiceSubjectMismatch}
            pickMode
            onTogglePickMode={() => undefined}
            selectedEntries={selectedEntries}
            onClearSelection={() => setPickedIds([])}
            allFree={allFree}
            paid={paid}
            onStartQuestion={onStartGeneratedQuestion}
            onAddToWrongBook={onAddGeneratedQuestion}
            savedGeneratedQuestionIds={savedGeneratedQuestionIds}
            onUsageChange={onUsageChange}
            selectionLocked
            onClose={() => setPracticeOpen(false)}
          />
        </div>
      )}

      {!cardPickMode && notebookMode && pickMode && (
        <div className="msc-notebook-selection-bar" role="toolbar" aria-label={notebooksCopy.notebook.selectionCount(pickedIds.length)}>
          <strong>{notebooksCopy.notebook.selectionCount(pickedIds.length)}</strong>
          <div className="msc-notebook-selection-actions">
            <button type="button" className="msc-btn msc-btn-secondary" disabled={!pickedIds.length} onClick={() => onMoveEntries?.(pickedIds)}>{notebooksCopy.notebook.move}</button>
            <button type="button" className="msc-btn msc-btn-secondary" disabled={!pickedIds.length || pickedIds.length > MAX_CARD_SOURCES} onClick={() => onGenerateCards?.(pickedIds)}>{notebooksCopy.notebook.generateCards}</button>
            <button
              type="button"
              className="msc-btn msc-btn-secondary"
              disabled={!pickedIds.length || practiceSubjectMismatch || pickedIds.length > MAX_SOURCE_WRONG_BOOK_ENTRIES}
              title={practiceSubjectMismatch ? notebooksCopy.notebook.practiceDifferentSubjects : undefined}
              onClick={() => setPracticeOpen(true)}
            >{notebooksCopy.notebook.practice}</button>
            <ActionMenu
              triggerAriaLabel={notebooksCopy.notebook.moreSelectionActions}
              menuAriaLabel={notebooksCopy.notebook.moreSelectionActions}
              items={[{
                id: "delete",
                label: notebooksCopy.notebook.deleteSelected,
                icon: <Trash2 size={16} />,
                danger: true,
                disabled: !pickedIds.length,
                onSelect: () => onDeleteEntries?.(pickedIds),
              }]}
            />
          </div>
          {practiceSubjectMismatch && <span className="msc-notebook-selection-note" role="status">{notebooksCopy.notebook.practiceDifferentSubjects}</span>}
        </div>
      )}
    </div>
  );
}
