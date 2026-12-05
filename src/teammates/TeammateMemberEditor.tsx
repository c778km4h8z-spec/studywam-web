import { useState, type FormEvent } from "react";
import { BOT_PROFILE_LIMITS } from "../../shared/botProfiles.ts";
import { memberAptitude, memberGender, type TeammateMember } from "../../shared/teammateRoster.ts";
import { resolveMateLook } from "../../shared/mateLook.ts";
import MateLookPicker from "./MateLookPicker.tsx";
import { saveMateLook } from "./rosterStorage.ts";
import { storedLookFor } from "./storedLooks.ts";
import { TEAMMATE_APTITUDES, type TeammateAptitude, type TeammateGender } from "../../shared/teammateIds.ts";
import { botProfilesCopy as fields } from "../copy/botProfiles.ts";
import { teammatesPageCopy as copy } from "../copy/teammatesPage.ts";
import SpeakerBadge from "./SpeakerBadge.tsx";
import "./botProfiles.css";

// The current level is the model's own judgement (state.level); the learner sets who the teammate is and where it starts.
type Field = "name" | "personality" | "speakingStyle";
const FIELDS: readonly { key: Field; label: string; max: number }[] = [
  { key: "name", label: fields.name, max: BOT_PROFILE_LIMITS.name },
  { key: "personality", label: fields.personality, max: BOT_PROFILE_LIMITS.personality },
  { key: "speakingStyle", label: fields.speakingStyle, max: BOT_PROFILE_LIMITS.speakingStyle },
];

export const genderLabel = (gender: TeammateGender | "random") =>
  gender === "male" ? copy.genderMale : gender === "female" ? copy.genderFemale : copy.genderRandom;
export const aptitudeLabel = (aptitude: TeammateAptitude) =>
  aptitude === "top" ? copy.aptitudeTop : aptitude === "struggling" ? copy.aptitudeStruggling : copy.aptitudeMiddle;

/** One teammate's name and persona. Saving replaces the member in the roster. */
export default function TeammateMemberEditor({ member, ownerId, slot, onSave, onForget, onRemove, onCancel }: {
  member: TeammateMember; ownerId: string; slot?: number; onSave: (member: TeammateMember) => void; onForget: (index: number) => void; onRemove: () => void; onCancel: () => void;
}) {
  // The look is not part of the roster (older app versions must keep reading it): it has its own store, written on save.
  // The draft starts from the face drawn today (picked earlier, or generated from the id).
  const [draft, setDraft] = useState(member), [look, setLook] = useState(() => resolveMateLook(member.id, memberGender(member), storedLookFor(member.id))), [error, setError] = useState(""), [saved, setSaved] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    // The state is the model's own; saving the persona keeps the latest stored state.
    try { onSave({ ...draft, name: draft.name.trim(), ...(member.state ? { state: member.state } : {}) }); saveMateLook(member.id, look, ownerId); setSaved(true); setError(""); }
    catch { setError(copy.invalid); setSaved(false); }
  };
  return <form className="msc-bot-profiles msc-mates-editor" onSubmit={submit} aria-labelledby="mates-editor-title">
    <h2 id="mates-editor-title" className="msc-mates-editor-title"><span className="msc-mate-portrait" data-speaker data-speaker-slot={slot}><SpeakerBadge id={member.id} name={member.name} gender={memberGender(member)} look={look} /></span>{copy.editTitle(member.name)}</h2>
    <MateLookPicker look={look} gender={memberGender(member)} name={draft.name || member.name} slot={slot} onChange={next => { setLook(next); setSaved(false); }} />
    <TeammateMemoryView focus={member.state?.focus || ""} level={member.state?.level || ""} learner={member.state?.learner || ""} memory={member.state?.memory || []} onForget={onForget} />
    <p className="msc-mates-gender-fixed">{copy.genderFixed(genderLabel(memberGender(member)))}</p>
    <fieldset className="msc-bot-profile-group msc-mates-aptitude" aria-describedby="mate-aptitude-hint">
      <legend>{copy.aptitude}</legend>
      <div className="msc-mates-aptitude-options">
        {TEAMMATE_APTITUDES.map(aptitude => <label key={aptitude} className="msc-mates-check">
          <input type="radio" name="mate-aptitude" value={aptitude} checked={memberAptitude(draft) === aptitude}
            onChange={() => { setDraft({ ...draft, aptitude }); setSaved(false); }} />{aptitudeLabel(aptitude)}
        </label>)}
      </div>
      <small id="mate-aptitude-hint">{copy.aptitudeHint}</small>
    </fieldset>
    <fieldset className="msc-bot-profile-group">
      {FIELDS.map(field => {
        const id = `mate-${field.key}`;
        return <label key={field.key} htmlFor={id} className="msc-bot-profile-field">
          <span>{field.label}</span>
          {field.key === "name"
            ? <input id={id} value={draft.name} maxLength={field.max} required onChange={event => { setDraft({ ...draft, name: event.target.value }); setSaved(false); }} aria-describedby={`${id}-hint`} />
            : <textarea id={id} value={draft[field.key]} maxLength={field.max} rows={2} onChange={event => { setDraft({ ...draft, [field.key]: event.target.value }); setSaved(false); }} aria-describedby={`${id}-hint`} />}
          <small id={`${id}-hint`}>{field.key === "name" ? fields.nameLimit(field.max) : fields.limit(field.max)}</small>
        </label>;
      })}
    </fieldset>
    {error && <p role="alert">{error}</p>}{saved && <p role="status">{copy.saved}</p>}
    <div className="msc-mates-editor-actions">
      <button type="submit" className="msc-btn msc-btn-primary">{copy.save}</button>
      <button type="button" className="msc-btn msc-btn-text" onClick={onCancel}>{copy.cancel}</button>
      <button type="button" className="msc-btn msc-btn-text msc-mates-remove" onClick={onRemove}>{copy.remove}</button>
    </div>
  </form>;
}

/** What the model keeps about itself: its level, its reading of the learner, and long-term memories the learner can delete. */
export function TeammateMemoryView({ focus, level, learner, memory, onForget }: { focus?: string; level?: string; learner?: string; memory: readonly string[]; onForget: (index: number) => void }) {
  return <section className="msc-mates-memory" aria-labelledby="mates-memory-title">
    <h3 id="mates-memory-title">{copy.memory}</h3>
    {level !== undefined && <dl>
      <dt>{copy.focus}</dt><dd>{focus || copy.focusUnset}</dd>
      <dt>{copy.level}</dt><dd>{level || copy.notJudged}</dd>
      <dt>{copy.learner}</dt><dd>{learner || copy.notJudged}</dd>
    </dl>}
    {memory.length ? <ul>{memory.map((item, index) => <li key={`${index}-${item}`}><span>{item}</span>
      <button type="button" className="msc-btn msc-btn-text" aria-label={`${copy.forget}: ${item}`} onClick={() => onForget(index)}>{copy.forget}</button></li>)}</ul>
      : <p className="msc-meta">{copy.noMemory}</p>}
  </section>;
}
