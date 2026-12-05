import { useEffect, useId, useRef, useState } from "react";
import { ROOM_AI_CAP_MAX, ROOM_AI_CAP_MIN, ROOM_AI_TURNS_FOR_OTHERS_PER_HOUR, validRoomOwnerCap, type RoomOwnerCap } from "../../shared/multiplayerCaps.ts";
import { multiplayerCopy as copy } from "../copy/multiplayer.ts";

/** Edits stay local until the owner's broadcast confirms the stored limit. */
export default function RoomCapSettings({ value, disabled, host, onSave }: {
  value: RoomOwnerCap; disabled: boolean; host: boolean; onSave: (value: RoomOwnerCap) => Promise<boolean>;
}) {
  const id = useId();
  const [draft, setDraft] = useState(String(value === null ? ROOM_AI_TURNS_FOR_OTHERS_PER_HOUR : value));
  const [unlimited, setUnlimited] = useState(value === null), [saving, setSaving] = useState(false);
  const [result, setResult] = useState<"saved" | "failed" | null>(null);
  const confirmed = useRef(value); confirmed.current = value;
  const generation = useRef(0);
  const restore = () => { setUnlimited(confirmed.current === null); setDraft(String(confirmed.current === null ? ROOM_AI_TURNS_FOR_OTHERS_PER_HOUR : confirmed.current)); };
  useEffect(() => { restore(); }, [value]);
  useEffect(() => () => { generation.current++; }, []);
  useEffect(() => { if (disabled) { generation.current++; if (saving) setResult("failed"); setSaving(false); restore(); } }, [disabled]);
  const next = unlimited ? null : Number(draft);
  const valid = unlimited || draft.trim() !== "" && validRoomOwnerCap(next);
  const save = async () => {
    if (!valid || saving || disabled) return;
    const version = ++generation.current;
    setSaving(true); setResult(null);
    const ok = await onSave(next).catch(() => false);
    if (generation.current !== version) return;
    setSaving(false); setResult(ok ? "saved" : "failed"); restore();
  };
  return <div className="msc-room-cap" aria-busy={saving}>
    <label className="msc-bot-profile-field" htmlFor={id}><span>{copy.capLabel}</span>
      <input id={id} type="number" min={ROOM_AI_CAP_MIN} max={ROOM_AI_CAP_MAX} step={1} value={draft}
        disabled={disabled || saving || unlimited} onChange={event => { setDraft(event.target.value); setResult(null); }} aria-describedby={`${id}-hint`} /></label>
    <label className="msc-mates-check"><input type="checkbox" checked={unlimited} disabled={disabled || saving}
      onChange={event => { setUnlimited(event.target.checked); setResult(null); }} />{copy.capUnlimited}</label>
    <small id={`${id}-hint`} className="msc-meta">{copy.capRange}</small>
    {host && <small className="msc-meta">{copy.capHostHint}</small>}
    <button type="button" className="msc-btn msc-btn-text" disabled={disabled || saving || !valid} onClick={() => void save()}>{saving ? copy.capSaving : copy.capSave}</button>
    {result && <p role={result === "failed" ? "alert" : "status"}>{result === "saved" ? copy.capSaved : copy.capSaveFailed}</p>}
  </div>;
}
