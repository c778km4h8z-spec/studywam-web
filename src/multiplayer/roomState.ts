import type { RoomOwnerCap } from "../../shared/multiplayerCaps.ts";
import type { RoomMemory, RoomMessage, ServerFrame } from "../../shared/multiplayerProtocol.ts";

/** What a room shows, built from the frames its connection receives (pure, so a reconnect that replays frames ends in
 * the same state). Messages are kept in sequence order, each once. */
export type RoomNotice = { key: string; reason: "owner_cap" | "ai_quota" | "ai_pending" | "ai_failed" | "rate_limited" | "text_too_long" | "room_log_full" | "room_closed" | "invalid_frame" | "image_missing"; speaker?: string; turnId?: string; ownerId?: string; perHour?: number };
export type RoomLiveState = {
  status: "connecting" | "open" | "reconnecting" | "closed" | "removed";
  messages: RoomMessage[];
  latest: number;
  online: string[];
  /** The AI about to speak, if any. */
  thinking: { speaker: string; ownerId?: string; turnId?: string } | null;
  notices: RoomNotice[];
  memory: RoomMemory[];
  /** Whose AIs stay quiet (speak only when @-named): owner id to the ids; the host's list may hold "teacher". */
  quiet: Record<string, string[]>;
  caps: Record<string, RoomOwnerCap>;
  /** Messages being sent (by clientId) and not yet confirmed by the room. */
  sending: Record<string, string>;
};
export const initialRoomState = (): RoomLiveState => ({ status: "connecting", messages: [], latest: 0, online: [], thinking: null, notices: [], memory: [], quiet: {}, caps: {}, sending: {} });

function addMessages(state: RoomLiveState, incoming: readonly RoomMessage[]): RoomLiveState {
  if (!incoming.length) return state;
  const bySeq = new Map(state.messages.map(message => [message.seq, message]));
  for (const message of incoming) bySeq.set(message.seq, message);
  const messages = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  const sending = { ...state.sending };
  for (const message of incoming) if (message.kind === "human") delete sending[message.clientId];
  for (const message of incoming) if (message.kind === "ai" && message.turnId) state = finishTurn(state, message.turnId);
  return { ...state, messages, latest: Math.max(state.latest, messages.at(-1)?.seq ?? 0), sending };
}
function finishTurn(state: RoomLiveState, turnId: string): RoomLiveState {
  return { ...state, notices: state.notices.filter(notice => notice.reason !== "ai_pending" || notice.turnId !== turnId),
    thinking: state.thinking?.turnId === turnId ? null : state.thinking };
}
let noticeKey = 0;
export function applyFrame(state: RoomLiveState, frame: ServerFrame): RoomLiveState {
  switch (frame.type) {
    case "welcome": return { ...state, status: frame.status === "closed" ? "closed" : "open", online: frame.online, quiet: frame.quiet || {}, caps: frame.caps || {} };
    case "cap": return { ...state, caps: { ...state.caps, [frame.ownerId]: frame.perHour } };
    case "quiet": {
      const quiet = { ...state.quiet };
      if (frame.speakers.length) quiet[frame.ownerId] = frame.speakers; else delete quiet[frame.ownerId];
      return { ...state, quiet };
    }
    case "messages": return addMessages(state, frame.messages);
    case "message": return { ...addMessages(state, [frame.message]), ...(frame.message.kind === "ai" && !frame.message.turnId && !state.thinking?.turnId && state.thinking?.speaker === frame.message.speaker ? { thinking: null } : {}) };
    case "ai_finished": return finishTurn(state, frame.turnId);
    case "ai_pending_snapshot": return { ...state, notices: state.notices.filter(notice => notice.reason !== "ai_pending" || Boolean(notice.turnId && frame.turnIds.includes(notice.turnId))) };
    case "presence": return { ...state, online: frame.online };
    case "closed": return { ...state, status: "closed", thinking: null };
    case "ai": return { ...state, thinking: frame.speaker ? { speaker: frame.speaker, ...(frame.turnId ? { turnId: frame.turnId } : {}), ...(frame.ownerId ? { ownerId: frame.ownerId } : {}) } : null };
    case "memory": {
      const seen = new Set(state.memory.map(item => `${item.speaker}:${item.seq}`));
      return { ...state, memory: [...state.memory, ...frame.items.filter(item => !seen.has(`${item.speaker}:${item.seq}`))] };
    }
    case "notice":
      if (frame.reason === "ai_pending" && frame.turnId && state.notices.some(notice => notice.reason === "ai_pending" && notice.turnId === frame.turnId)) return state;
      return { ...state, notices: [...state.notices, { key: `n${++noticeKey}`, reason: frame.reason, speaker: frame.speaker, ...("turnId" in frame && frame.turnId ? { turnId: frame.turnId } : {}), ...(frame.reason === "owner_cap" ? { ownerId: frame.ownerId, perHour: frame.perHour } : {}) }].slice(-5) };
    case "error": {
      const sending = { ...state.sending };
      if (frame.clientId) delete sending[frame.clientId];
      return { ...state, sending, notices: [...state.notices, { key: `n${++noticeKey}`, reason: frame.reason }].slice(-5) };
    }
    case "pong": return state;
  }
  return state;
}
export const dismissNotice = (state: RoomLiveState, key: string): RoomLiveState => ({ ...state, notices: state.notices.filter(notice => notice.key !== key) });
