import useMotionItems from "../ui/useMotionItems.ts";
import MotionRow from "../ui/MotionRow.tsx";
import { useEffect, useState, type ReactNode } from "react";
import Pagination from "../ui/Pagination.tsx";
import usePagedSection from "../ui/usePagedSection.ts";
import Squiggle from "../ui/Squiggle.tsx";
import { paperLibraryCopy as copy } from "../copy/paperLibrary.ts";

type Entry = { id: string; sectionId?: unknown };
function Chapter<T extends Entry>({ id, name, items, selected, resetKey, focusId, render }: { id: string; name: string; items: T[]; selected: boolean; resetKey: string; focusId?: string; render: (item: T) => ReactNode }) {
  const page = usePagedSection(items, 10, resetKey);
  const motionItems = useMotionItems(page.items, `${resetKey}|${page.page}`);
  const focusIndex = items.findIndex(item => item.id === focusId);
  useEffect(() => {
    if (focusIndex >= 0) page.setPage(Math.floor(focusIndex / 10) + 1);
  }, [focusId, focusIndex]);
  return <section className={`paper-book-chapter${selected ? " is-current" : ""}`} aria-label={name}>
    <h2>{name} <span className="paper-meta">{copy.chapterCount(items.length)}</span></h2>
    <div className="paper-book-chapter-rows">{motionItems.map(({item,present})=><MotionRow key={item.id} present={present}>{render(item)}</MotionRow>)}</div>
    <Pagination label={name} idPrefix={`notebook-section-${id}`} page={page.page} pageCount={page.pageCount} onChange={page.setPage} />
  </section>;
}
export default function NotebookChapterList<T extends Entry>({ sections, items, resetKey, focusId, render }: { sections: Array<{ id: string; name: string }>; items: T[]; resetKey: string; focusId?: string; render: (item: T) => ReactNode }) {
  const known = new Set(sections.map(s => s.id));
  const groups = [...sections.map(s => ({ ...s, items: items.filter(item => item.sectionId === s.id) })), { id: "none", name: copy.noChapter, items: items.filter(item => !known.has(String(item.sectionId || ""))) }];
  const [selected, setSelected] = useState(groups.find(g => g.items.length)?.id || "none");
  useEffect(() => { setSelected(groups.find(g => g.items.length)?.id || "none"); }, [resetKey]);
  const active = groups.some(g => g.id === selected) ? selected : groups[0]?.id;
  useEffect(() => { const found = groups.find(g => g.items.some(item => item.id === focusId)); if (found) setSelected(found.id); }, [focusId]);
  return <div className="paper-book-chapters">
    <nav className="paper-book-directory" aria-label={copy.chapters}><p className="paper-meta">{copy.chapters}</p>{groups.map(g => <button type="button" key={g.id} aria-current={active === g.id ? "page" : undefined} onClick={() => setSelected(g.id)}><span>{g.name}{active === g.id && <Squiggle width={70} />}</span><span className="paper-meta">{g.items.length}</span></button>)}</nav>
    <div className="paper-book-chapter-paper paper-notebook">{groups.map(g => <Chapter key={g.id} {...g} selected={active === g.id} resetKey={resetKey} focusId={focusId} render={render} />)}</div>
  </div>;
}
