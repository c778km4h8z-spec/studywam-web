import { useEffect, useState } from "react";
import { Users } from "lucide-react";
import { multiplayerCopy as copy } from "../copy/multiplayer.ts";
import { teammatesPageCopy } from "../copy/teammatesPage.ts";
import SectionHead from "../teammates/SectionHead.tsx";
import { intlLocale } from "../i18n/locale.ts";
import type { RoomSummary } from "../../shared/multiplayer.ts";
import { listRooms, type MultiplayerAuth } from "./multiplayerApi.ts";
import "./multiplayer.css";

/** The learner's rooms as rows in the teammates list (name, people, host / closed tags), the heading's small "+" is the "new / join" entry.
 * `refreshKey` changes whenever the page moves, so the rows follow rooms made, left or closed. */
export default function RoomListSection({ ownerId, auth, activeRoomId, newActive, refreshKey, onOpenRoom, onNew }: { ownerId: string; auth: MultiplayerAuth;
  activeRoomId?: string; newActive: boolean; refreshKey: string; onOpenRoom: (roomId: string) => void; onNew: () => void }) {
  const [rooms, setRooms] = useState<RoomSummary[] | null>(null);
  useEffect(() => {
    let live = true;
    listRooms(auth).then(list => { if (live) setRooms(list); }).catch(() => { if (live) setRooms(previous => previous || []); });
    return () => { live = false; };
  }, [ownerId, refreshKey]);
  const when = (at: string) => new Intl.DateTimeFormat(intlLocale(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(at));
  return <>
    <SectionHead title={copy.section} addLabel={copy.newRoomJoin} onAdd={onNew} addClass="msc-rooms-new" active={newActive} />
    {rooms !== null && rooms.length === 0 && <p className="msc-meta">{teammatesPageCopy.noneYet}</p>}
    <ul className="msc-rooms-section">
      {(rooms || []).map(room => <li key={room.id}><button type="button" className={`msc-mates-row${room.id === activeRoomId ? " is-active" : ""}`}
        aria-current={room.id === activeRoomId ? "true" : undefined} onClick={() => onOpenRoom(room.id)}>
        <span className="msc-mates-faces"><Users size={18} aria-hidden="true" /></span>
        <span className="msc-mates-row-copy"><strong>{room.title}</strong>
          <small>{room.role === "host" && <span className="msc-mates-tag">{copy.hostTag}</span>}{room.status === "closed" && <span className="msc-mates-tag">{copy.closedTag}</span>}
            {copy.people(room.people)} · {copy.lastActive(when(room.lastActivityAt))}</small></span>
      </button></li>)}
    </ul>
  </>;
}
