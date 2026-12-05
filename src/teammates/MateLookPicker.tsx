import { Shuffle, ChevronLeft, ChevronRight } from "lucide-react";
import { MATE_LOOK_PARTS, randomMateLook, stepMateLook, type MateLook, type MateLookPart } from "./mateLook.ts";
import type { TeammateGender } from "../../shared/teammateIds.ts";
import { mateLookCopy as copy } from "../copy/mateLook.ts";
import { MateFace } from "./SpeakerBadge.tsx";
import "./mateLookPicker.css";

/** Large preview of a teammate's face plus a left / right switch for each part and a "random" button.
 * Fully controlled: the caller keeps the look (the editor saves it into the roster as `look`). */
export default function MateLookPicker({ look, gender, name, slot, onChange }: {
  look: MateLook; gender: TeammateGender; name: string; slot?: number; onChange: (look: MateLook) => void;
}) {
  return <section className="msc-look-picker" aria-labelledby="mate-look-title">
    <h3 id="mate-look-title">{copy.title}</h3>
    <div className="msc-look-stage">
      <span className="msc-look-preview msc-speaker-badge" data-speaker data-speaker-slot={slot} role="img" aria-label={copy.preview(name)}>
        <MateFace look={look} />
      </span>
      <button type="button" className="msc-btn msc-look-random" aria-label={copy.randomLabel} onClick={() => onChange(randomMateLook(gender))}>
        <Shuffle size={16} aria-hidden="true" />{copy.random}
      </button>
    </div>
    <ul className="msc-look-rows">
      {MATE_LOOK_PARTS.map(part => <li key={part} className="msc-look-row">
        <button type="button" className="msc-look-step" data-part={part} data-step="previous" aria-label={copy.previous(copy[part])} onClick={() => onChange(stepMateLook(look, part as MateLookPart, -1, gender))}><ChevronLeft size={20} aria-hidden="true" /></button>
        <span className="msc-look-part">{copy[part]}</span>
        <button type="button" className="msc-look-step" data-part={part} data-step="next" aria-label={copy.next(copy[part])} onClick={() => onChange(stepMateLook(look, part as MateLookPart, 1, gender))}><ChevronRight size={20} aria-hidden="true" /></button>
      </li>)}
    </ul>
    <small>{copy.hint}</small>
  </section>;
}
