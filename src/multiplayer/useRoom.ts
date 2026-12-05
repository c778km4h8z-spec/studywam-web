import { validRoomOwnerCap, type RoomOwnerCap } from "../../shared/multiplayerCaps.ts";
import { useEffect, useReducer, useRef } from "react";
import { applyFrame, dismissNotice, initialRoomState, type RoomLiveState } from "./roomState.ts";
import { RoomConnection } from "./roomConnection.ts";
import { roomTicket, type MultiplayerAuth } from "./multiplayerApi.ts";
import { storeRoomMemory } from "./roomMemory.ts";
import { readRoster, saveRoster } from "../teammates/rosterStorage.ts";
import { multiplayerCopy as copy } from "../copy/multiplayer.ts";
import type { RoomQuote, ServerFrame } from "../../shared/multiplayerProtocol.ts";

type Action = { type: "frame"; frame: ServerFrame } | { type: "status"; status: RoomLiveState["status"] }
  | { type: "sending"; clientId: string; text: string } | { type: "dismiss"; key: string } | { type: "reset" };
function reducer(state: RoomLiveState, action: Action): RoomLiveState {
  switch (action.type) {
    case "frame": return applyFrame(state, action.frame);
    // A closed room stays closed (readable) while the line comes and goes.
    case "status": return { ...state, status: state.status === "closed" && action.status === "open" ? "closed" : action.status };
    case "sending": return { ...state, sending: { ...state.sending, [action.clientId]: action.text } };
    case "dismiss": return dismissNotice(state, action.key);
    case "reset": return initialRoomState();
  }
}
export const ROOM_CAP_CONFIRM_MS = 8000;
const clientId = () => `c${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;

/** A room's live state and sending into it. Messages typed while the line is down go out (once) after it is back; what
 * the learner's own teammates noted goes into the roster, marked as coming from a room. */
export function useRoom(roomId: string, ownerId: string, auth: MultiplayerAuth, options: { remember?: boolean } = {}) {
  const [state, dispatch] = useReducer(reducer, undefined, initialRoomState);
  const connection = useRef<RoomConnection | null>(null), latest = useRef(0), authRef = useRef(auth);
  authRef.current = auth; latest.current = state.latest;
  const rememberRef = useRef(options.remember !== false); rememberRef.current = options.remember !== false;
  const pictures = useRef(new Map<string, string[]>());
  const capPending = useRef<{ value: RoomOwnerCap; finish: (ok: boolean) => void } | null>(null);
  const failCap = () => capPending.current?.finish(false);

  useEffect(() => {
    pictures.current.clear();
    latest.current = 0;
    dispatch({ type: "reset" });
    let active = true;
    const live = new RoomConnection({ ticket: () => roomTicket(authRef.current, roomId), latest: () => latest.current,
      onFrame: frame => {
        if (!active) return;
        dispatch({ type: "frame", frame });
        if (frame.type === "cap" && frame.ownerId === ownerId && capPending.current?.value === frame.perHour) capPending.current.finish(true);
        if (frame.type === "error" || frame.type === "closed" || frame.type === "welcome" && frame.status === "closed") failCap();
      }, onStatus: status => {
        if (!active) return;
        if (status !== "open") failCap();
        dispatch({ type: "status", status });
      } });
    connection.current = live;
    void live.start();
    return () => { active = false; failCap(); live.stop(); if (connection.current === live) connection.current = null; };
  }, [roomId, ownerId]);
  const pending = useRef(state.sending); pending.current = state.sending;
  // The uploaded pictures of messages not yet confirmed, so a resend after a reconnect carries them again.
  useEffect(() => {
    for (const id of [...pictures.current.keys()]) if (!(id in state.sending)) pictures.current.delete(id);
  }, [state.sending]);
  useEffect(() => {
    if (state.status !== "open") return;
    for (const [id, text] of Object.entries(pending.current)) {
      const images = pictures.current.get(id);
      connection.current?.send({ type: "say", clientId: id, text, ...(images ? { images } : {}) });
    }
  }, [state.status]);
  useEffect(() => {
    if (state.memory.length) storeRoomMemory(ownerId, roomId, state.memory, copy.roomMemoryNote, { read: readRoster, save: saveRoster }, { remember: rememberRef.current });
  }, [state.memory.length, ownerId, roomId]);
  /** `images`: ids of pictures already uploaded to this room (the text may then be empty). */
  const say = (text: string, quote?: RoomQuote, images?: string[]) => {
    const id = clientId();
    if (images?.length) pictures.current.set(id, images);
    dispatch({ type: "sending", clientId: id, text });
    connection.current?.send({ type: "say", clientId: id, text, ...(quote ? { quote } : {}), ...(images?.length ? { images } : {}) });
  };
  // The learner's own quiet list, sent whole (the room checks that every id is theirs and tells everyone).
  const setQuiet = (speakers: string[]) => { connection.current?.send({ type: "quiet", speakers }); };
  /** A socket write is only a request: the owner's matching broadcast confirms persistence. */
  const setCap = (perHour: RoomOwnerCap): Promise<boolean> => {
    if (!validRoomOwnerCap(perHour) || state.status !== "open" || capPending.current || !connection.current) return Promise.resolve(false);
    return new Promise(resolve => {
      const pending = { value: perHour, finish: (ok: boolean) => {
        if (capPending.current !== pending) return;
        capPending.current = null;
        clearTimeout(timer);
        resolve(ok);
      } };
      const timer = setTimeout(() => pending.finish(false), ROOM_CAP_CONFIRM_MS);
      capPending.current = pending;
      if (!connection.current?.send({ type: "cap", perHour })) pending.finish(false);
    });
  };
  return { state, say, setQuiet, setCap, dismiss: (key: string) => dispatch({ type: "dismiss", key }) };
}
