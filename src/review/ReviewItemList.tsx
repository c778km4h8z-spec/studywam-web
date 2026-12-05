import { useState, type ReactNode } from "react";
import ActionMenu from "../ui/ActionMenu.tsx";
import MathText from "../ui/MathText.tsx";
import { paperLibraryCopy as copy } from "../copy/paperLibrary.ts";
import { formatReviewDay, reviewItemKey, type ReviewItemView } from "./reviewQueue.ts";
import "./reviewQueue.css";

/*
 * One list of review items (due, upcoming, mastered): title, subtitle, state and a "more" menu.
 * Shared by the review page and the shelf's "Due for review" / "Mastered" lists (F19 R3).
 * Without onStart a row only shows its state; without onOpenExplain the menu only has delete.
 */

export function displayItemTitle(item: ReviewItemView): ReactNode {
  return <MathText text={item.title} />;
}

export function ReviewItemRow({
  item,
  future = false,
  onStart,
  onDelete,
  onOpenExplain,
  deleting,
}: {
  item: ReviewItemView;
  future?: boolean;
  onStart?: (item: ReviewItemView) => void;
  onDelete: (item: ReviewItemView) => void;
  onOpenExplain?: (item: ReviewItemView) => void;
  deleting: boolean;
}) {
  return (
    <li className={`msc-review-row${item.locked ? " is-locked" : ""}`}>

      <div className="msc-review-row-main">
        <div className="msc-review-row-title">{displayItemTitle(item)}</div>
        <div className="msc-review-row-subtitle"><MathText text={item.subtitle} /></div>
      </div>
      {!future && !item.locked && onStart ? <button type="button" className="msc-btn msc-btn-text paper-review-row-start" onClick={() => onStart(item)}>{item.kind === "wrong" ? copy.redo : copy.recall}</button> : <span className={`msc-review-row-state${future ? " is-future" : ""}`}>
        {item.locked ? copy.locked : item.status === "mastered" ? copy.mastered : future ? copy.reviewAt(formatReviewDay(item.dueAt)) : copy.due}
      </span>}
      <ActionMenu triggerAriaLabel={copy.more(item.title)} menuAriaLabel={copy.more(item.title)} items={[
        ...(onOpenExplain ? [{ id: "explain", label: copy.explain, onSelect: () => onOpenExplain(item) }] : []),
        { id: "delete", label: copy.remove, disabled: deleting, danger: true, onSelect: () => onDelete(item) },
      ]} />
    </li>
  );
}

export default function ReviewItemList({
  title,
  items,
  future,
  onStart,
  onDelete,
  onOpenExplain,
  deletingKey,
  collapsible = false,
}: {
  title: string;
  items: readonly ReviewItemView[];
  future?: boolean;
  onStart?: (item: ReviewItemView) => void;
  onDelete: (item: ReviewItemView) => void;
  onOpenExplain?: (item: ReviewItemView) => void;
  deletingKey: string;
  collapsible?: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (items.length === 0) return null;
  return (
    <section className="msc-review-list-section" aria-label={title}>
      <div className="msc-review-list-heading">
        {collapsible ? (
          <h3>
            <button type="button" className="msc-review-mastered-toggle" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
              {copy.masteredSummary(items.length)}
            </button>
          </h3>
        ) : (
          <>
            <h3>{title}</h3>
            <span className="paper-meta">{copy.count(items.length)}</span>
          </>
        )}
      </div>
      {(!collapsible || open) && <ul className="msc-review-list">
        {items.map((item) => (
          <ReviewItemRow
            key={reviewItemKey(item)}
            item={item}
            future={future}
            onStart={onStart}
            onDelete={onDelete}
            onOpenExplain={onOpenExplain}
            deleting={deletingKey === reviewItemKey(item)}
          />
        ))}
      </ul>}
    </section>
  );
}
