import { useState, type FormEvent } from "react";
import SpeakerBadge from "./SpeakerBadge.tsx";
import { BOT_PROFILE_LIMITS, type TeacherBotProfile } from "../../shared/botProfiles.ts";
import { botProfilesCopy as copy } from "../copy/botProfiles.ts";
import "./botProfiles.css";

type Field = "name" | "personality" | "speakingStyle" | "teachingStyle";
const FIELDS: readonly { key: Field; label: string; max: number }[] = [
  { key: "name", label: copy.name, max: BOT_PROFILE_LIMITS.name },
  { key: "personality", label: copy.personality, max: BOT_PROFILE_LIMITS.personality },
  { key: "speakingStyle", label: copy.speakingStyle, max: BOT_PROFILE_LIMITS.speakingStyle },
  { key: "teachingStyle", label: copy.teachingStyle, max: BOT_PROFILE_LIMITS.teachingStyle },
];

/** The single teacher's persona: name, personality, speaking style and the teaching style the learner prefers. */
export default function TeacherProfileEditor({ profile, onSave }: { profile: TeacherBotProfile; onSave: (profile: TeacherBotProfile) => void }) {
  const [draft, setDraft] = useState(profile), [error, setError] = useState(""), [saved, setSaved] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    try { onSave({ ...draft, name: draft.name.trim() }); setSaved(true); setError(""); }
    catch { setError(copy.invalid); setSaved(false); }
  };
  return <section className="msc-bot-profiles" aria-labelledby="teacher-profile-title">
    <h1 id="teacher-profile-title" className="msc-mates-editor-title"><span className="msc-mate-portrait" data-speaker="teacher"><SpeakerBadge id="teacher" name={copy.teacher} /></span>{copy.teacher}</h1>
    <form onSubmit={submit}>
      <fieldset className="msc-bot-profile-group" data-bot-id="teacher">
        {FIELDS.map(field => {
          const id = `bot-profile-teacher-${field.key}`;
          return <label key={field.key} htmlFor={id} className="msc-bot-profile-field">
            <span>{field.label}</span>
            {field.key === "name"
              ? <input id={id} value={draft.name} maxLength={field.max} required onChange={event => { setDraft({ ...draft, name: event.target.value }); setSaved(false); }} aria-describedby={`${id}-hint`} />
              : <textarea id={id} value={draft[field.key]} maxLength={field.max} rows={3} placeholder={field.key === "teachingStyle" ? copy.teachingStylePlaceholder : undefined} onChange={event => { setDraft({ ...draft, [field.key]: event.target.value }); setSaved(false); }} aria-describedby={`${id}-hint`} />}
            <small id={`${id}-hint`}>{field.key === "name" ? copy.nameLimit(field.max) : copy.limit(field.max)}</small>
          </label>;
        })}
      </fieldset>
      {error && <p role="alert">{error}</p>}{saved && <p role="status">{copy.saved}</p>}
      <button type="submit" className="msc-btn msc-btn-primary">{copy.save}</button>
    </form>
  </section>;
}
