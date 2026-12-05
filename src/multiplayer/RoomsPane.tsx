import { useState, type FormEvent } from "react";
import { Users } from "lucide-react";
import { multiplayerCopy as copy } from "../copy/multiplayer.ts";
import { MULTIPLAYER_LIMITS, normalizeInviteCode, validNickname, validRoomTitle, INVITE_CODE_PATTERN, type RoomTeammate } from "../../shared/multiplayer.ts";
import { memberAptitude, memberGender, memberProfile, type TeammateMember } from "../../shared/teammateRoster.ts";
import type { TeacherBotProfile } from "../../shared/botProfiles.ts";
import SpeakerBadge from "../teammates/SpeakerBadge.tsx";
import { createRoom, joinRoom, MultiplayerError, type MultiplayerAuth } from "./multiplayerApi.ts";
import { saveNickname, savedNickname } from "./hiddenMembers.ts";
import "./multiplayer.css";

/** A teammate as it goes into a room: its persona, aptitude and gender, never its memories or state. */
export const roomTeammate = (member: TeammateMember): RoomTeammate => ({ ...memberProfile(member), aptitude: memberAptitude(member), gender: memberGender(member) });
const errorText = (cause: unknown) => cause instanceof MultiplayerError && cause.message ? cause.message : copy.loadFailed;

/** The right-hand pane for opening a room or joining one by its code (the rooms themselves are in RoomListSection, in the left column). */
export default function RoomsPane({ ownerId, auth, members, teacher, joinCode, onOpen }: { ownerId: string; auth: MultiplayerAuth;
  members: readonly TeammateMember[]; teacher: TeacherBotProfile; joinCode?: string; onOpen: (roomId: string) => void }) {
  const [error, setError] = useState("");
  const [mode, setMode] = useState<"create" | "join">(joinCode ? "join" : "create");
  const [title, setTitle] = useState(""), [code, setCode] = useState(joinCode || ""), [nickname, setNickname] = useState(() => savedNickname(ownerId));
  const [chosen, setChosen] = useState<string[]>([]), [busy, setBusy] = useState(false);
  const teammates = members.filter(member => chosen.includes(member.id)).map(roomTeammate);
  const valid = validNickname(nickname) && (mode === "create" ? validRoomTitle(title) : INVITE_CODE_PATTERN.test(normalizeInviteCode(code)));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!valid || busy) return;
    setBusy(true); setError("");
    try {
      saveNickname(ownerId, nickname.trim());
      const room = mode === "create" ? await createRoom(auth, { title: title.trim(), nickname: nickname.trim(), teacher, teammates })
        : await joinRoom(auth, { code: normalizeInviteCode(code), nickname: nickname.trim(), teammates });
      onOpen(room.id);
    } catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  };
  return <section className="msc-rooms" aria-labelledby="rooms-title">
    <h2 id="rooms-title"><Users size={18} aria-hidden="true" />{copy.title}</h2>
    <p className="msc-meta">{copy.intro}</p>
    <p className="msc-rooms-safety">{copy.safety}</p>
    <div className="msc-rooms-actions">
      <button type="button" className={`msc-btn ${mode === "create" ? "msc-btn-primary" : "msc-btn-ghost"}`} aria-pressed={mode === "create"} onClick={() => setMode("create")}>{copy.create}</button>
      <button type="button" className={`msc-btn ${mode === "join" ? "msc-btn-primary" : "msc-btn-ghost"}`} aria-pressed={mode === "join"} onClick={() => setMode("join")}>{copy.join}</button>
    </div>
    <form className="msc-mates-add-form msc-rooms-form" onSubmit={submit} aria-label={mode === "create" ? copy.create : copy.join}>
      {mode === "create" ? <label className="msc-bot-profile-field" htmlFor="room-title"><span>{copy.roomTitle}</span>
        <input id="room-title" value={title} maxLength={MULTIPLAYER_LIMITS.title} placeholder={copy.roomTitlePlaceholder} onChange={event => setTitle(event.target.value)} /></label>
        : <label className="msc-bot-profile-field" htmlFor="room-code"><span>{copy.code}</span>
          <input id="room-code" value={code} maxLength={9} autoCapitalize="characters" autoComplete="off" placeholder={copy.codePlaceholder} onChange={event => setCode(event.target.value)} /></label>}
      <label className="msc-bot-profile-field" htmlFor="room-nickname"><span>{copy.nickname}</span>
        <input id="room-nickname" value={nickname} maxLength={MULTIPLAYER_LIMITS.nickname} placeholder={copy.nicknamePlaceholder} aria-describedby="room-nickname-hint" onChange={event => setNickname(event.target.value)} />
        <small id="room-nickname-hint">{copy.nicknameHint}</small></label>
      <fieldset className="msc-mates-group-members"><legend>{copy.bring}</legend>
        {members.length ? members.map(member => <label key={member.id} className="msc-mates-check">
          <input type="checkbox" checked={chosen.includes(member.id)} disabled={!chosen.includes(member.id) && chosen.length >= MULTIPLAYER_LIMITS.teammatesPerPerson}
            onChange={event => setChosen(previous => event.target.checked ? [...previous, member.id] : previous.filter(id => id !== member.id))} />
          <span data-speaker data-speaker-slot={members.indexOf(member)}><SpeakerBadge id={member.id} name={member.name} gender={memberGender(member)} /></span>{member.name}</label>)
          : <p className="msc-meta">{copy.noTeammates}</p>}
        <small>{copy.bringHint}</small>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <div className="msc-mates-editor-actions">
        <button type="submit" className="msc-btn msc-btn-primary" disabled={!valid || busy}>{busy ? (mode === "create" ? copy.creating : copy.joining) : mode === "create" ? copy.createAction : copy.joinAction}</button>
      </div>
    </form>
  </section>;
}
