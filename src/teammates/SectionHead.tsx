import { Plus } from "lucide-react";

/** A group heading in the conversation list with a small "+" at its right end that goes straight to that group's create form. */
export default function SectionHead({ title, addLabel, onAdd, active, addClass }: { title: string; addLabel: string; onAdd: () => void; active?: boolean; addClass?: string }) {
  return <div className="msc-mates-section-head">
    <h2 className="msc-mates-section">{title}</h2>
    <button type="button" className={`msc-mates-section-add${addClass ? ` ${addClass}` : ""}${active ? " is-active" : ""}`} aria-label={addLabel} title={addLabel} onClick={onAdd}>
      <Plus size={16} aria-hidden="true" />
    </button>
  </div>;
}
