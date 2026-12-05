import Squiggle from "../ui/Squiggle.tsx";
import "../paper-utility.css";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { Pencil, Trash2 } from "lucide-react";
import ActionMenu from "../ui/ActionMenu.tsx";
import { memoryCopy as copy } from "../copy/memory.ts";
import { companionMemoryCopy } from "../copy/companionMemory.ts";
import { teammatesCopy as teammateNames } from "../copy/teammates.ts";
import { intlLocale } from "../i18n/locale.ts";
import { groupTeacherMemories, scopedTeammateIds, teammateScopedMemories, type MemoryBlock } from "./memoryBlocks.ts";
import type { TeammateNotes } from "./CompanionMemories.tsx";
import { MEMORY_CONTENT_MAX_CHARS, memoryLimitIsUnlimited, type LearningMemory, type MemorySubject } from "../../shared/learningMemory.ts";
import type { MemoryImportCounts, MemoryState } from "./useLearningMemories.ts";
import MemoryImport from "./MemoryImport.tsx";
import "./memory.css";
import { teammateName } from "../teammates/teammateName.ts";

type Actions = {
  add: (content: string, subject: MemorySubject | null) => Promise<unknown>;
  update: (id: string, content: string) => Promise<unknown>;
  remove: (id: string) => Promise<unknown>;
  clearAll: () => Promise<unknown>;
  reload: () => Promise<unknown>;
};

export type MemoryPageProps = Actions & {
  state: MemoryState;
  onOpenSubscription?: () => void;
  onOpenEntry?: (entryId: string) => void;
  onOpenConversation?: (sessionId: string) => void;
  /** The learner's names for the teacher and teammates; without it the generic labels are shown. */
  companionName?: (id: string) => string;
  /** Teammates and the impressions they noted in the roster (shown in the teammates area). */
  teammates?: readonly TeammateNotes[];
  onForgetNote?: (teammateId: string, index: number) => void;
  /** Room for the memory switches (batch 2); rendered under the intro. */
  settings?: ReactNode;
  /** Tidy and save text pasted from another AI (P5). */
  importFromAi?: (text: string) => Promise<MemoryImportCounts>;
  /** Open the import panel on first render (`/memory?import=1`). */
  importOpen?: boolean;
};

const length = (value: string) => Array.from(value).length;
const formatDate = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};

const shortDate = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : new Intl.DateTimeFormat(intlLocale(), { month: "short", day: "numeric" }).format(date);
};

type RowProps = Pick<MemoryPageProps, "onOpenEntry" | "onOpenConversation" | "companionName"> & {
  writable: boolean; actions: Actions; onError: (message: string) => void; onRemoved?: () => void;
};

/** One line per block: name, a one-line summary (truncated by CSS), date. Click to expand the entries in place. */
function BlockRow({ id, name, summary, updatedAt, open, onToggle, children }: {
  id: string; name: string; summary: string; updatedAt?: string; open: boolean; onToggle: () => void; children: ReactNode;
}) {
  return (
    <li className="msc-memory-block" data-open={open}>
      <button type="button" className="msc-memory-block-head" aria-expanded={open} aria-controls={`${id}-entries`} onClick={onToggle}>
        <span className="msc-memory-block-name">{name}</span>
        <span className="msc-memory-block-summary">{summary}</span>
        <span className="msc-memory-block-date msc-meta">{updatedAt ? copy.blockUpdated(shortDate(updatedAt)) : ""}</span>
      </button>
      {open && <div id={`${id}-entries`} className="msc-memory-block-entries">{children}</div>}
    </li>
  );
}

function Evidence({ memory, onOpenEntry, onOpenConversation }: { memory: LearningMemory } & Pick<MemoryPageProps, "onOpenEntry" | "onOpenConversation">) {
  const first = memory.evidence[0];
  if (!first) return null;
  if (first.type === "entry" && onOpenEntry) return <button type="button" className="msc-btn msc-btn-text msc-memory-source" onClick={() => onOpenEntry(first.id)}>{copy.fromEntry}</button>;
  if (first.type === "conversation" && onOpenConversation) return <button type="button" className="msc-btn msc-btn-text msc-memory-source" onClick={() => onOpenConversation(first.id)}>{copy.fromConversation}</button>;
  return <span className="msc-meta">{first.type === "card" ? copy.fromCard : first.type === "entry" ? copy.fromEntry : copy.fromConversation}</span>;
}

export function MemoryRow({ memory, writable, actions, onError, onRemoved, companionName = id => teammateName(id), ...links }: {
  memory: LearningMemory; writable: boolean; actions: Actions; onError: (message: string) => void; onRemoved?: () => void;
} & Pick<MemoryPageProps, "onOpenEntry" | "onOpenConversation" | "companionName">) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(memory.content);
  const [busy, setBusy] = useState(false);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try { await actions.update(memory.id, draft); setEditing(false); }
    catch (error) { onError((error as Error).message); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    setBusy(true);
    try { await actions.remove(memory.id); onRemoved?.(); }
    catch (error) { onError((error as Error).message); setBusy(false); }
  };
  // 加入时间总是显示；内容改过（更新时间晚于加入时间）才再写更新时间。
  const edited = Date.parse(memory.updatedAt) > Date.parse(memory.createdAt);
  const tags = [
    memory.kind !== "other" ? copy.kinds[memory.kind] : null,
    memory.subject ? copy.subjects[memory.subject] : null,
    copy.addedAt(formatDate(memory.createdAt)),
    edited ? copy.updatedAt(formatDate(memory.updatedAt)) : null,
  ].filter(Boolean).join(" · ");
  const companions = [...new Set(memory.evidence.flatMap(evidence => evidence.companionId ? [evidence.companionId] : []))];

  if (editing) {
    return (
      <li className="msc-memory-row">
        <form className="msc-memory-form" onSubmit={save}>
          <label className="msc-visually-hidden" htmlFor={`memory-edit-${memory.id}`}>{copy.editLabel}</label>
          <textarea id={`memory-edit-${memory.id}`} className="msc-textarea" rows={2} value={draft} maxLength={MEMORY_CONTENT_MAX_CHARS} onChange={(e) => setDraft(e.target.value)} autoFocus />
          <div className="msc-memory-form-actions">
            <span className="msc-meta">{copy.counter(length(draft))}</span>
            <button type="button" className="msc-btn msc-btn-text" onClick={() => { setEditing(false); setDraft(memory.content); }} disabled={busy}>{copy.cancel}</button>
            <button type="submit" className="msc-btn msc-btn-secondary" disabled={busy || !draft.trim() || length(draft) > MEMORY_CONTENT_MAX_CHARS}>{busy ? copy.saving : copy.save}</button>
          </div>
        </form>
      </li>
    );
  }
  return (
    <li className="msc-memory-row" aria-busy={busy}>
      <div className="msc-memory-body">
        <p className="msc-memory-content">{memory.content}</p>
        {memory.evidence.some(evidence => evidence.quote) && <details className="msc-memory-evidence"><summary>{copy.originalQuote}</summary>
          {memory.evidence.filter(evidence => evidence.quote).map((evidence, index) => <blockquote key={index}>{evidence.quote}</blockquote>)}
          <p className="msc-meta">{copy.quoteRetention}</p>
        </details>}
        <div className="msc-memory-meta">
          <span className="msc-meta">{tags}</span>
          {companions.map(id => <span className="msc-meta" key={id}>{companionMemoryCopy.scope(companionName(id))}</span>)}
          <Evidence memory={memory} {...links} />
        </div>
      </div>
      <ActionMenu triggerAriaLabel={copy.moreActions(memory.content)} menuAriaLabel={copy.moreActions(memory.content)} items={[
        ...(writable ? [{ id: "edit", label: copy.edit, icon: <Pencil size={16} />, onSelect: () => setEditing(true) }] : []),
        { id: "delete", label: copy.delete, icon: <Trash2 size={16} />, danger: true, onSelect: remove },
      ]} />
    </li>
  );
}

function AddBar({ actions, disabled, onError }: { actions: Actions; disabled: boolean; onError: (message: string) => void }) {
  const [content, setContent] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!content.trim()) return;
    setBusy(true);
    try { await actions.add(content, null); setContent(""); }
    catch (error) { onError((error as Error).message); }
    finally { setBusy(false); }
  };
  const tooLong = length(content) > MEMORY_CONTENT_MAX_CHARS;
  return (
    <form className="msc-memory-addbar" onSubmit={submit}>
      <label className="msc-visually-hidden" htmlFor="memory-add-content">{copy.addLabel}</label>
      <input id="memory-add-content" className="msc-input" type="text" value={content} maxLength={MEMORY_CONTENT_MAX_CHARS}
        placeholder={copy.addPlaceholder} disabled={disabled || busy} onChange={(e) => setContent(e.target.value)} />
      <button type="submit" className="msc-btn msc-btn-primary" disabled={disabled || busy || !content.trim() || tooLong}>{busy ? copy.adding : copy.addButton}</button>
    </form>
  );
}

export default function MemoryPage({ state, onOpenSubscription, onOpenEntry, onOpenConversation, companionName, teammates, onForgetNote, settings, importFromAi, importOpen, ...actions }: MemoryPageProps) {
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const report = (message: string) => { setNotice(""); setError(message); };
  // The row (or the whole list) that had focus is gone after a delete: move focus to the list, or the page title when
  // the list itself is gone, so keyboard and screen-reader users keep their place (audit: accessibility).
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [openKey, setOpenKey] = useState("");
  const toggle = (key: string) => setOpenKey(current => current === key ? "" : key);
  // After a delete the row (maybe its whole block) is gone: focus the heading of the area it was in, else the page title.
  const keepFocus = (areaId?: string) => { setTimeout(() => ((areaId && document.getElementById(areaId)) || titleRef.current)?.focus({ preventScroll: true }), 0); };

  if (state.status === "loading") return <main className="msc-memory-page paper-utility-page"><h1>{copy.title}<Squiggle width={70}/></h1><p className="msc-meta" role="status">{copy.loading}</p></main>;
  if (state.status === "disabled") return <main className="msc-memory-page paper-utility-page"><h1>{copy.title}<Squiggle width={70}/></h1><p>{copy.disabled}</p></main>;
  if (state.status === "error") {
    return (
      <main className="msc-memory-page paper-utility-page">
        <h1>{copy.title}<Squiggle width={70}/></h1>
        <p role="alert">{copy.loadFailed}</p>
        <button type="button" className="msc-btn msc-btn-secondary" onClick={() => void actions.reload()}>{copy.retry}</button>
      </main>
    );
  }

  const { limit, writable } = state;
  // 一个列表，不区分谁写的；最近更新的在前。
  const memories = [...state.memories].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const unlimited = memoryLimitIsUnlimited(limit);
  const full = writable && !unlimited && memories.length >= limit;
  const clearAll = async () => {
    try { await actions.clearAll(); setConfirmingClear(false); setError(""); setNotice(copy.cleared); keepFocus("memory-teacher-title"); }
    catch (cause) { report((cause as Error).message); }
  };
  const baseRow = { writable, actions, onError: report, onOpenEntry, onOpenConversation, companionName };
  const rowProps = (areaId: string): RowProps => ({ ...baseRow, onRemoved: () => keepFocus(areaId) });
  const { you, subjects } = groupTeacherMemories(memories);
  const blockName = (area: "you" | "subjects", block: MemoryBlock) => area === "subjects" ? copy.subjects[block.key as keyof typeof copy.subjects]
    : block.key === "preference" ? copy.blockPreference : block.key === "profile" ? copy.blockProfile : copy.blockOther;
  const summaryOf = (items: readonly string[]) => copy.blockSummary(items.slice(0, 3));
  const teacherBlocks = (area: "you" | "subjects", blocks: MemoryBlock[]) => blocks.length > 0 && (
    <section className="msc-memory-area" aria-labelledby={`memory-${area}-title`}>
      <h3 id={`memory-${area}-title`} tabIndex={-1}>{area === "you" ? copy.youTitle : copy.subjectsTitle}</h3>
      <ul className="msc-memory-blocks">{blocks.map(block => {
        const key = `${area}:${block.key}`, name = blockName(area, block);
        return <BlockRow key={key} id={`memory-block-${area}-${block.key}`} name={name} summary={summaryOf(block.memories.map(item => item.content))}
          updatedAt={block.updatedAt} open={openKey === key} onToggle={() => toggle(key)}>
          <ul className="msc-memory-list">{block.memories.map(memory => <MemoryRow key={memory.id} memory={memory} {...rowProps(`memory-${area}-title`)} />)}</ul>
        </BlockRow>;
      })}</ul>
    </section>
  );
  // Teammates: roster impressions plus learning memories scoped to the same teammate (also ids no longer in the roster).
  const known = new Set((teammates || []).map(mate => mate.id));
  const people = [
    ...(teammates || []).map(mate => ({ id: mate.id, name: mate.name, notes: mate.notes })),
    ...scopedTeammateIds(state.memories).filter(id => !known.has(id)).map(id => ({ id, name: companionName?.(id) ?? teammateName(id), notes: [] as string[] })),
  ].map(person => ({ ...person, scoped: teammateScopedMemories(state.memories, person.id) }))
    .filter(person => person.notes.length > 0 || person.scoped.length > 0);
  const showTeammates = teammates !== undefined || people.length > 0;

  return (
    <main className="msc-memory-page paper-utility-page">
      <header className="msc-memory-header">
        <h1 ref={titleRef} tabIndex={-1}>{copy.title}<Squiggle width={70}/></h1>
        {(writable || memories.length > 0) && (
          <p className="msc-meta">
            {[writable ? unlimited ? copy.count(memories.length) : copy.usage(memories.length, limit) : "",
              memories.length ? copy.lastUpdated(formatDate(memories[0].updatedAt)) : ""].filter(Boolean).join(" · ")}
          </p>
        )}
      </header>
      <p className="msc-memory-intro">{copy.intro}</p>
      {settings}

      {!writable && (
        <section className="msc-memory-plan" aria-label={copy.planTitle}>
          <p><strong>{memories.length ? copy.planDowngraded : copy.planTitle}</strong></p>
          {!memories.length && <p>{copy.planBody}</p>}
          {onOpenSubscription && <button type="button" className="msc-btn msc-btn-secondary" onClick={onOpenSubscription}>{copy.upgrade}</button>}
        </section>
      )}
      {(writable || memories.length > 0) && (
        <section className="msc-memory-group" aria-labelledby="memory-teacher-title">
          <h2 id="memory-teacher-title" tabIndex={-1}>{copy.teacherTitle}</h2>
          <p className="msc-meta">{copy.teacherIntro}</p>
          {(you.length || subjects.length) ? <>{teacherBlocks("you", you)}{teacherBlocks("subjects", subjects)}</>
            : <p className="msc-meta">{copy.empty}</p>}
        </section>
      )}

      {showTeammates && (
        <section className="msc-memory-group msc-memory-area" aria-labelledby="memory-teammates-title">
          <h2 id="memory-teammates-title" tabIndex={-1}>{copy.teammatesTitle}</h2>
          <p className="msc-meta">{copy.companionsIntro}</p>
          {people.length ? <ul className="msc-memory-blocks">{people.map(person => {
            const key = `mate:${person.id}`;
            return <BlockRow key={key} id={`memory-block-mate-${person.id}`} name={person.name} open={openKey === key} onToggle={() => toggle(key)}
              summary={summaryOf([...person.scoped.map(item => item.content), ...person.notes])}>
              <ul className="msc-memory-list">
                {person.scoped.map(memory => <MemoryRow key={memory.id} memory={memory} {...rowProps("memory-teammates-title")} />)}
                {person.notes.map((item, index) => <li key={`${index}-${item}`} className="msc-memory-row">
                  <span className="msc-memory-body">{item}</span>
                  <button type="button" className="msc-btn msc-btn-text" aria-label={copy.companionForget(item)}
                    onClick={() => { onForgetNote?.(person.id, index); keepFocus("memory-teammates-title"); }}>{copy.delete}</button>
                </li>)}
              </ul>
            </BlockRow>;
          })}</ul> : <p className="msc-meta">{copy.companionsEmpty}</p>}
        </section>
      )}

      {writable && <AddBar actions={actions} disabled={full} onError={report} />}
      {(importFromAi || importOpen) && <MemoryImport writable={writable} initialOpen={importOpen} onImport={importFromAi} />}
      {full && <p className="msc-meta" role="status">{copy.full(limit)}</p>}
      {error && <p className="msc-memory-error" role="alert">{error}</p>}
      {notice && <p className="msc-meta" role="status">{notice}</p>}

      {memories.length > 0 && (
        <footer className="msc-memory-footer">
          {confirmingClear ? (
            <div className="msc-memory-confirm" role="alertdialog" aria-labelledby="memory-clear-title" aria-describedby="memory-clear-body">
              <p id="memory-clear-title"><strong>{copy.clearConfirmTitle(memories.length)}</strong></p>
              <p id="memory-clear-body" className="msc-meta">{copy.clearConfirmBody}</p>
              <div className="msc-memory-form-actions">
                <button type="button" className="msc-btn msc-btn-text" onClick={() => setConfirmingClear(false)}>{copy.cancel}</button>
                <button type="button" className="msc-btn msc-btn-danger" onClick={() => void clearAll()}>{copy.clearConfirm}</button>
              </div>
            </div>
          ) : (
            <button type="button" className="msc-btn msc-btn-text" onClick={() => setConfirmingClear(true)}>{copy.clearAll}</button>
          )}
        </footer>
      )}
    </main>
  );
}
