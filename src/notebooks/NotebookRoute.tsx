import Presence from "../ui/Presence.tsx";
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import NotebookShelfPage from "./NotebookShelfPage.tsx";
import NotebookPage from "./NotebookPage.tsx";
import NotebookEditor from "./NotebookEditor.tsx";
import NotebookOverlay from "./NotebookOverlay.tsx";
import { notebooksCopy } from "../copy/notebooks.ts";
import type { Notebook, NotebookCover, NotebookSection } from "./notebookModel.ts";
import type WrongBookRoute from "../wrongBook/WrongBookRoute.tsx";
import type CardsRoute from "../flashcards/CardsRoute.tsx";
import useModalFocus from "../ui/useModalFocus.ts";
import NotebookConversations, { NotebookStudyUpgrade } from "../notebookStudy/NotebookConversations.tsx";
import NotebookModeDialog from "../notebookStudy/NotebookModeDialog.tsx";
import NotebookBriefDialog from "../notebookStudy/NotebookBriefDialog.tsx";
import { notebookPageTab } from "../notebookStudy/notebookStudyView.ts";
import type { NotebookPageTab, NotebookStudyRouteData } from "../notebookStudy/types.ts";
import { notebookStudyCopy } from "../copy/notebookStudy.ts";
import { canManageNotebooks, guardNotebookManagement, type NotebookManagementActions } from "../notebookStudy/notebookManagement.ts";
import { createNotebookMaterialsApi } from "../notebookStudy/materialsApi.ts";
import { applyNotebookMaterialDeletion, materialDeletionOutcomeText } from "../notebookStudy/notebookMaterialDeletion.ts";
import { notebookMaterialsCopy as materialCopy } from "../copy/notebookMaterials.ts";
import NotebookMaterialPanel from "../notebookStudy/NotebookMaterialPanel.tsx";


type ShelfEntry = ComponentProps<typeof NotebookShelfPage>["entries"][number];
type ShelfCard = ComponentProps<typeof NotebookShelfPage>["cards"][number];
type MoveSelection = { entryIds?: string[]; cardIds?: string[] };

type NotebookActions = NotebookManagementActions;

export type NotebookRouteProps = {
  notebooks: Notebook[];
  entries: ShelfEntry[];
  cards: ShelfCard[];
  daysUntil: (value: any) => number;
  wrongBookProps: ComponentProps<typeof WrongBookRoute>;
  cardsProps: ComponentProps<typeof CardsRoute>;
  canUseWrongBook: boolean;
  canUseCards: boolean;
  actions: NotebookActions;
  onOpenReview: () => void;
  /** F19 R3: the shelf's due / mastered lists. */
  reviewLists?: ComponentProps<typeof NotebookShelfPage>["reviewLists"];
  study?: NotebookStudyRouteData;
};

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useModalFocus<HTMLDivElement>(true, onClose);
  return <NotebookOverlay><div className="msc-notebook-modal-layer"><button type="button" className="msc-notebook-modal-backdrop" onClick={onClose} aria-label={notebooksCopy.actionMenu.closeMenu} /><div ref={ref} className="msc-notebook-modal" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}><h2>{title}</h2>{children}</div></div></NotebookOverlay>;
}

export default function NotebookRoute(props: NotebookRouteProps) {
  const { id } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const canManage = canManageNotebooks(Boolean(props.study), props.canUseWrongBook, props.canUseCards);
  const managementRef = useRef(canManage);
  managementRef.current = canManage;
  const managementActions = guardNotebookManagement(props.actions, () => managementRef.current);
  const latestManagementActions = useRef(managementActions);
  latestManagementActions.current = managementActions;
  const requestedTab = notebookPageTab(params.get("tab") || (params.has("focus") ? "wrong" : null), Boolean(props.study) && id !== "pending", props.study?.canStudy === true);
  const [studyModeOpen, setStudyModeOpen] = useState(false);
  const [briefOpen, setBriefOpen] = useState(false);
  const [sectionManager, setSectionManager] = useState(false);
  const [coverEditor, setCoverEditor] = useState(false);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [deleteMode, setDeleteMode] = useState<"choose" | "confirm">("choose");
  const [deleteChoice, setDeleteChoice] = useState<"move" | "delete">("move");
  const [deleteEntryIds, setDeleteEntryIds] = useState<string[]>([]);
  const [destinationId, setDestinationId] = useState("");
  const [materialDeleting, setMaterialDeleting] = useState(false);
  const [materialDeleteError, setMaterialDeleteError] = useState("");
  const [materialPartial, setMaterialPartial] = useState<{ ownerId: string; bookId: string; kind: "delete" | "move"; destinationId?: string; destinationName: string } | null>(null);
  const materialScope = useRef({ ownerId: props.study?.ownerId || "", writable: props.study?.canStudy === true, canManage, notebooks: props.notebooks });
  materialScope.current = { ownerId: props.study?.ownerId || "", writable: props.study?.canStudy === true, canManage, notebooks: props.notebooks };
  const materialOperation = useRef(0);
  const materialAbort = useRef<AbortController | null>(null);
  useEffect(() => {
    materialAbort.current?.abort();
    materialOperation.current++; setMaterialDeleting(false); setMaterialDeleteError(""); setDeleteId(null);
    setMaterialPartial(null);
    return () => { materialOperation.current++; materialAbort.current?.abort(); };
  }, [props.study?.ownerId, props.study?.canStudy]);
  const [moveSelection, setMoveSelection] = useState<MoveSelection | null>(null);
  const [moveDestinationId, setMoveDestinationId] = useState("");
  const [moveSectionId, setMoveSectionId] = useState<string>("");
  const [sectionName, setSectionName] = useState("");
  const notebook = props.notebooks.find((book) => book.id === id) || null;
  const knownIds = new Set(props.notebooks.map((book) => book.id));
  const pending = id === "pending";
  const pageEntries = id ? props.entries.filter((entry) => pending ? !entry.notebookId || !knownIds.has(entry.notebookId) : entry.notebookId === id) : [];
  const pageCards = id ? props.cards.filter((card) => pending ? !card.notebookId || !knownIds.has(card.notebookId) : card.notebookId === id) : [];
  const moveDestinations = props.notebooks.filter((book) => pending || book.id !== id);
  const placement = pending ? {} : { notebookId: id, sectionId: null };
  const wrongRecord = props.wrongBookProps as Record<string, any>;
  const cardRecord = props.cardsProps as Record<string, any>;
  const notebookWrongBookProps = {
    ...props.wrongBookProps,
    focusEntryId: params.get("focus") || "",
    notebookSections: notebook?.sections || [],
    onMoveEntry: (entryId: string) => {
      if (!managementRef.current) return;
      setMoveSelection({ entryIds: [entryId] });
      setMoveDestinationId(props.notebooks.find((book) => book.id !== id)?.id || "");
      setMoveSectionId("");
    },
    onMoveEntries: (entryIds: string[]) => {
      if (!managementRef.current) return;
      setMoveSelection({ entryIds });
      setMoveDestinationId(props.notebooks.find((book) => book.id !== id)?.id || "");
      setMoveSectionId("");
    },
    onGenerateCards: (entryIds: string[]) => cardRecord.actions.useSelectedCardSources(entryIds, pending ? undefined : id),
    onDeleteEntries: (entryIds: string[]) => setDeleteEntryIds(entryIds),
    addEntry: (...args: unknown[]) => {
      const requested = (args[5] || {}) as { sectionId?: string | null };
      return wrongRecord.addEntry(...args.slice(0, 5), { ...placement, sectionId: Object.hasOwn(requested, "sectionId") ? requested.sectionId : null });
    },
  } as ComponentProps<typeof WrongBookRoute>;
  const notebookCardsProps = {
    ...props.cardsProps,
    addFlashcard: () => cardRecord.addFlashcard(placement),
    onMoveCard: (cardId: string) => {
      if (!managementRef.current) return;
      setMoveSelection({ cardIds: [cardId] });
      setMoveDestinationId(props.notebooks.find((book) => book.id !== id)?.id || "");
      setMoveSectionId("");
    },
    actions: {
      ...cardRecord.actions,
      chooseCardSources: () => cardRecord.actions.chooseCardSources(pageEntries.map((entry) => entry.id), id),
      saveGeneratedCards: (cards: unknown[]) => cardRecord.actions.saveGeneratedCards(cards, pending ? undefined : id),
    },
  } as ComponentProps<typeof CardsRoute>;

  useEffect(() => {
    if (id) return;
    const focus = params.get("focus");
    if (!focus) return;
    const entry = props.entries.find((item) => item.id === focus);
    if (!entry) return;
    const target = entry.notebookId && knownIds.has(entry.notebookId) ? entry.notebookId : "pending";
    navigate(`/notebooks/${encodeURIComponent(target)}?focus=${encodeURIComponent(focus)}`, { replace: true });
  }, [id, location.search, navigate, props.entries, props.notebooks]);

  const openNotebook = (notebookId: string, options: { tab?: "wrong" | "cards"; focus?: string } = {}) => {
    const query = new URLSearchParams();
    const nextTab = options.tab || requestedTab;
    if (nextTab !== "wrong") query.set("tab", nextTab);
    if (options.focus) query.set("focus", options.focus);
    navigate(`/notebooks/${encodeURIComponent(notebookId)}${query.size ? `?${query}` : ""}`);
  };
  const selectTab = (next: NotebookPageTab) => navigate({ pathname: location.pathname, search: props.study || next !== "wrong" ? `?tab=${next}` : "" }, { replace: true });
  const clearDelete = () => { materialOperation.current++; materialAbort.current?.abort(); setMaterialDeleting(false); setMaterialDeleteError(""); setMaterialPartial(null); setDeleteId(null); setDeleteMode("choose"); setDeleteChoice("move"); setDestinationId(""); };
  const closeDelete = () => {
    if (materialDeleting) return;
    if (materialPartial) { materialOperation.current++; setDeleteId(null); return; }
    clearDelete();
  };
  const deletingBook = props.notebooks.find((book) => book.id === deleteId) || null;
  const deleteCounts = deletingBook ? {
    wrong: props.entries.filter((item) => item.notebookId === deletingBook.id).length,
    cards: props.cards.filter((item) => item.notebookId === deletingBook.id).length,
  } : { wrong: 0, cards: 0 };
  const requestDelete = (bookId: string) => {
    if (!managementRef.current) return;
    if (materialPartial && props.study?.canStudy && materialPartial.ownerId === props.study.ownerId) {
      setDeleteId(materialPartial.bookId); setDeleteChoice(materialPartial.kind === "move" ? "move" : "delete");
      setDestinationId(materialPartial.destinationId || ""); setDeleteMode(materialPartial.kind === "delete" ? "confirm" : "choose");
      return;
    }
    const hasContent = props.entries.some((item) => item.notebookId === bookId) || props.cards.some((item) => item.notebookId === bookId);
    setDeleteId(bookId);
    const destination = props.notebooks.find((item) => item.id !== bookId)?.id || "";
    setDestinationId(destination);
    setDeleteChoice(hasContent && destination ? "move" : "delete");
    setMaterialDeleteError("");
  };
  const materialFirst = async (kind: "delete" | "move", bookId: string, local: () => boolean | Promise<boolean>, target?: string) => {
    const study = props.study;
    if (!study?.canStudy || materialDeleting) return;
    if (materialPartial && (materialPartial.ownerId !== study.ownerId || materialPartial.bookId !== bookId
      || materialPartial.kind !== kind || materialPartial.destinationId !== target)) { setMaterialDeleteError(materialCopy.partialLocked); return; }
    const operation = ++materialOperation.current;
    const stop = new AbortController(); materialAbort.current = stop;
    const abortRequest = () => stop.abort(study.requestOptions.signal?.reason);
    if (study.requestOptions.signal?.aborted) abortRequest(); else study.requestOptions.signal?.addEventListener("abort", abortRequest, { once: true });
    setMaterialDeleting(true); setMaterialDeleteError("");
    try {
      const result = await applyNotebookMaterialDeletion({ kind, bookId, destinationId: target,
        api: signal => createNotebookMaterialsApi({ ...study.requestOptions, signal, ownerId: study.ownerId, currentOwnerId: () => materialScope.current.ownerId }), signal: stop.signal,
        current: () => ({ ...materialScope.current,
          writable: materialScope.current.writable && operation === materialOperation.current }), applyLocal: local });
      if (operation !== materialOperation.current) return;
      if (result.applied) { clearDelete(); navigate("/notebooks"); }
      else if (result.remoteCommitted) {
        setMaterialPartial({ ownerId: study.ownerId, bookId, kind, destinationId: target,
          destinationName: props.notebooks.find(book => book.id === target)?.name || materialCopy.originalDestination });
        setMaterialDeleteError(materialDeletionOutcomeText(result, kind));
      }
    } catch (cause) {
      if (operation === materialOperation.current) setMaterialDeleteError((cause as { reason?: string })?.reason === "material_operation_timed_out" ? materialCopy.deletionTimedOut
        : (cause as Error)?.message && (cause as Error).message !== "material_operation_unconfirmed" ? (cause as Error).message : materialCopy.deletionUnconfirmed);
    } finally { study.requestOptions.signal?.removeEventListener("abort", abortRequest); if (operation === materialOperation.current) setMaterialDeleting(false); }
  };

  if (!id) return <>
    <NotebookShelfPage canManage={canManage} upgradeContent={props.study ? <NotebookStudyUpgrade onOpenSubscription={props.study.onOpenSubscription} /> : null} notebooks={props.notebooks} entries={props.entries} cards={props.cards} daysUntil={props.daysUntil} onOpenNotebook={openNotebook} onOpenReview={props.onOpenReview} reviewLists={props.reviewLists} onCreate={managementActions.create} onRename={managementActions.rename} onChangeCover={managementActions.changeCover} onReorder={managementActions.reorder} onDelete={requestDelete} />
    {deletingBook && <DeleteDialog />}
  </>;

  function DeleteDialog() {
    if (!deletingBook || !canManage) return null;
    const dismiss = materialDeleting ? () => {} : closeDelete;
    const notices = props.study ? <><p className="msc-meta" data-testid="notebook-material-deletion-notice">{props.study.canStudy ? materialCopy.notebookMaterialDeletionNotice : materialCopy.notebookDeletionNotice}</p>
      {materialPartial && <p className="msc-meta" role="status">{materialPartial.kind === "move" ? materialCopy.partialMove(materialPartial.destinationName) : materialCopy.partialDelete}</p>}
      {materialDeleteError && <p role="alert">{materialDeleteError}</p>}{materialDeleting && <p role="status">{materialCopy.movingBeforeDelete}</p>}</> : null;
    if (deleteCounts.wrong === 0 && deleteCounts.cards === 0 && materialPartial?.kind !== "move") return <Modal title={notebooksCopy.deletion.emptyTitle} onClose={dismiss}>
      <p>{notebooksCopy.deletion.emptyBody(deletingBook.name)}</p>
      {notices}
      <div className="msc-notebook-modal-actions"><button type="button" className="msc-btn msc-btn-secondary" disabled={materialDeleting} onClick={dismiss}>{notebooksCopy.deletion.cancel}</button><button type="button" className="msc-btn msc-btn-danger" disabled={materialDeleting} onClick={() => {
        if (props.study?.canStudy) { void materialFirst("delete", deletingBook.id, () => latestManagementActions.current.deleteEmpty(deletingBook.id)); return; }
        if (managementActions.deleteEmpty(deletingBook.id)) closeDelete();
      }}>{notebooksCopy.deletion.confirm}</button></div>
    </Modal>;
    if (deleteMode === "confirm") return <Modal title={notebooksCopy.deletion.finalTitle} onClose={dismiss}>
      <p>{notebooksCopy.deletion.finalBody}</p>
      {notices}
      <div className="msc-notebook-modal-actions"><button type="button" className="msc-btn msc-btn-secondary" disabled={materialDeleting} onClick={dismiss}>{notebooksCopy.actionMenu.cancel}</button><button type="button" className="msc-btn msc-btn-danger" disabled={materialDeleting} onClick={async () => {
        if (props.study?.canStudy) { void materialFirst("delete", deletingBook.id, () => latestManagementActions.current.deleteWithContents(deletingBook.id)); return; }
        if (await managementActions.deleteWithContents(deletingBook.id)) { closeDelete(); navigate("/notebooks"); }
      }}>{notebooksCopy.deletion.confirm}</button></div>
    </Modal>;
    return <Modal title={notebooksCopy.deletion.contentTitle} onClose={dismiss}>
      <p>{notebooksCopy.deletion.contentBody(deleteCounts.wrong, deleteCounts.cards)}</p>
      {notices}
      <fieldset className="msc-notebook-delete-choices" disabled={materialDeleting || Boolean(materialPartial)}>
        <label><input type="radio" name="delete-notebook-choice" checked={deleteChoice === "move"} disabled={!destinationId} onChange={() => setDeleteChoice("move")} /><span>{notebooksCopy.deletion.moveChoice}</span></label>
        {deleteChoice === "move" && <select className="msc-input" aria-label={notebooksCopy.picker.selectNotebook} value={destinationId} onChange={(event) => setDestinationId(event.target.value)}>{props.notebooks.filter((book) => book.id !== deletingBook.id).map((book) => <option key={book.id} value={book.id}>{book.name}</option>)}</select>}
        <label><input type="radio" name="delete-notebook-choice" checked={deleteChoice === "delete"} onChange={() => setDeleteChoice("delete")} /><span>{notebooksCopy.deletion.deleteChoice}</span></label>
      </fieldset>
      <div className="msc-notebook-modal-actions"><button type="button" className="msc-btn msc-btn-secondary" disabled={materialDeleting} onClick={dismiss}>{notebooksCopy.deletion.cancel}</button><button type="button" className="msc-btn msc-btn-primary" disabled={materialDeleting || deleteChoice === "move" && !destinationId} onClick={() => {
        if (deleteChoice === "delete") { setDeleteMode("confirm"); return; }
        if (props.study?.canStudy) { void materialFirst("move", deletingBook.id, () => latestManagementActions.current.deleteAndMove(deletingBook.id, destinationId), destinationId); return; }
        if (managementActions.deleteAndMove(deletingBook.id, destinationId)) { closeDelete(); navigate("/notebooks"); }
      }}>{deleteChoice === "delete" ? notebooksCopy.deletion.continue : notebooksCopy.deletion.moveConfirm}</button></div>
    </Modal>;
  }

  return <>
    <NotebookPage
      notebook={notebook}
      canManage={canManage}
      pending={pending}
      tab={requestedTab}
      entries={pageEntries as never[]}
      cards={pageCards as never[]}
      wrongBookProps={notebookWrongBookProps}
      cardsProps={notebookCardsProps}
      canUseWrongBook={props.canUseWrongBook}
      canUseCards={props.canUseCards}
      daysUntil={props.daysUntil}
      onBack={() => navigate("/notebooks")}
      onSelectTab={selectTab}
      onOpenReview={props.onOpenReview}
      onRename={(name) => notebook && managementActions.rename(notebook.id, name)}
      onChangeCover={() => setCoverEditor(true)}
      onManageSections={() => setSectionManager(true)}
      onDelete={() => notebook && requestDelete(notebook.id)}
      study={props.study ? { ...props.study, materials: bookId => {
        const book = props.notebooks.find(item => item.id === bookId);
        return book ? <NotebookMaterialPanel notebook={book} writable={props.study!.canStudy} /> : null;
      } } : undefined}
      conversations={props.study && notebook ? <NotebookConversations notebook={notebook} study={props.study} onStart={() => setStudyModeOpen(true)} /> : null}
      onStudy={() => setStudyModeOpen(true)}
      onEditBrief={() => setBriefOpen(true)}
    />
    <Presence durationToken="--dur-fast">{studyModeOpen && notebook && props.study?.canStudy && <NotebookModeDialog key={`${props.study.ownerId}:${notebook.id}`} notebook={notebook} onStart={props.study.onStart} onClose={() => setStudyModeOpen(false)} onOpenBackup={props.study.onOpenBackup}
      content={[
        ...pageEntries.map(item => ({ kind: "wrong" as const, id: item.id, label: String(item.title || item.problem || notebookStudyCopy.unnamedContent).slice(0, 100), sectionId: typeof item.sectionId === "string" ? item.sectionId : null })),
        ...pageCards.map(item => ({ kind: "card" as const, id: item.id, label: String(item.front || notebookStudyCopy.unnamedContent).slice(0, 100), sectionId: typeof item.sectionId === "string" ? item.sectionId : null })),
      ]} />}</Presence>
    <Presence durationToken="--dur-fast">{briefOpen && notebook && props.study && <NotebookBriefDialog key={`${props.study.ownerId}:${notebook.id}`} notebookId={notebook.id} study={props.study} onClose={() => setBriefOpen(false)} />}</Presence>
    <Presence>{canManage && coverEditor && notebook && <NotebookEditor notebook={notebook} existingNames={props.notebooks.map((book) => book.name)} onCancel={() => setCoverEditor(false)} onSave={(name, cover) => { managementActions.rename(notebook.id, name); managementActions.changeCover(notebook.id, cover); setCoverEditor(false); }} />}</Presence>
    {canManage && sectionManager && notebook && <Modal title={notebooksCopy.sections.title} onClose={() => setSectionManager(false)}>
      <div className="msc-section-list">{[...notebook.sections].sort((a, b) => a.sortOrder - b.sortOrder).map((section, index, sections) => <div key={section.id}><input className="msc-input" aria-label={notebooksCopy.sections.rename} defaultValue={section.name} onBlur={(event) => event.target.value.trim() && managementActions.renameSection(notebook.id, section.id, event.target.value)} /><button type="button" className="msc-btn msc-btn-icon" aria-label={notebooksCopy.sections.moveUp} disabled={index === 0} onClick={() => { const ids = sections.map((item) => item.id); [ids[index - 1], ids[index]] = [ids[index], ids[index - 1]]; managementActions.reorderSections(notebook.id, ids); }}>↑</button><button type="button" className="msc-btn msc-btn-icon" aria-label={notebooksCopy.sections.moveDown} disabled={index === sections.length - 1} onClick={() => { const ids = sections.map((item) => item.id); [ids[index], ids[index + 1]] = [ids[index + 1], ids[index]]; managementActions.reorderSections(notebook.id, ids); }}>↓</button><button type="button" className="msc-btn msc-btn-text" onClick={() => managementActions.removeSection(notebook.id, section.id)}>{notebooksCopy.sections.delete}</button></div>)}</div>
      <p className="msc-meta">{notebooksCopy.sections.deleteHint}</p>
      <div className="msc-section-add"><input className="msc-input" value={sectionName} onChange={(event) => setSectionName(event.target.value)} placeholder={notebooksCopy.sections.name} /><button type="button" className="msc-btn msc-btn-primary" disabled={!sectionName.trim()} onClick={() => { if (managementActions.addSection(notebook.id, sectionName)) setSectionName(""); }}>{notebooksCopy.sections.add}</button></div>
    </Modal>}
    {deletingBook && <DeleteDialog />}
    {canManage && deleteEntryIds.length > 0 && <Modal title={notebooksCopy.notebook.deleteSelectedTitle(deleteEntryIds.length)} onClose={() => setDeleteEntryIds([])}>
      <p>{notebooksCopy.notebook.deleteSelectedBody}</p>
      <div className="msc-notebook-modal-actions"><button type="button" className="msc-btn msc-btn-secondary" onClick={() => setDeleteEntryIds([])}>{notebooksCopy.deletion.cancel}</button><button type="button" className="msc-btn msc-btn-danger" onClick={async () => { if (await wrongRecord.deleteEntries(deleteEntryIds)) setDeleteEntryIds([]); }}>{notebooksCopy.notebook.deleteSelected}</button></div>
    </Modal>}
    {canManage && moveSelection && <Modal title={notebooksCopy.notebook.moveTo} onClose={() => setMoveSelection(null)}>
      <label className="msc-notebook-field"><span>{notebooksCopy.picker.selectNotebook}</span><select className="msc-input" value={moveDestinationId} onChange={(event) => { setMoveDestinationId(event.target.value); setMoveSectionId(""); }}><option value="" disabled>{notebooksCopy.notebook.noMoveDestination}</option>{moveDestinations.map((book) => <option key={book.id} value={book.id}>{book.name}</option>)}</select></label>
      <label className="msc-notebook-field"><span>{notebooksCopy.picker.selectSection}</span><select className="msc-input" value={moveSectionId} onChange={(event) => setMoveSectionId(event.target.value)}><option value="">{notebooksCopy.picker.noSection}</option>{props.notebooks.find((book) => book.id === moveDestinationId)?.sections.map((section) => <option key={section.id} value={section.id}>{section.name}</option>)}</select></label>
      <div className="msc-notebook-modal-actions"><button type="button" className="msc-btn msc-btn-secondary" onClick={() => setMoveSelection(null)}>{notebooksCopy.actionMenu.cancel}</button><button type="button" className="msc-btn msc-btn-primary" disabled={!moveDestinationId} onClick={() => { if (managementActions.move({ ...moveSelection, notebookId: moveDestinationId, sectionId: moveSectionId || null })) setMoveSelection(null); }}>{notebooksCopy.notebook.moveTo}</button></div>
    </Modal>}
  </>;
}
