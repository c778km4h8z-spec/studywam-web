/** What travels over a multiplayer room's WebSocket (docs/MULTIPLAYER_PLAN.md, batch 3). Every message in a room has a
 * sequence number given by the room, so a browser that reconnects asks for what came after the last one it has. */

import { validRoomOwnerCap, type RoomOwnerCap } from "./multiplayerCaps.ts";
import { MAX_PAID_IMAGES_PER_TURN } from "./billing.ts";

export const MULTIPLAYER_TEXT_MAX = 2000;
/** Pictures one message may carry (the paid plans' per-turn limit); the browser has compressed them already. */
export const MULTIPLAYER_IMAGES_MAX = MAX_PAID_IMAGES_PER_TURN;
export { TEAMMATE_IMAGE_MEDIA_TYPES as MULTIPLAYER_IMAGE_MEDIA_TYPES } from "./teammateImages.ts";
/** One stored picture, decoded. */
export const MULTIPLAYER_IMAGE_MAX_BYTES = 1_500_000;
export const ROOM_IMAGE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** One client frame at most this long (a message, its quote and the envelope). */
export const MULTIPLAYER_FRAME_MAX = 8000;
/** Messages a room keeps (older ones are not dropped: the room stops taking new ones). */
export const MULTIPLAYER_ROOM_MESSAGES_MAX = 5000;
/** Messages one person may send in a short burst. */
export const MULTIPLAYER_RATE = Object.freeze({ messages: 8, windowMs: 10_000 });
/** Messages sent per backfill frame. */
export const MULTIPLAYER_BACKFILL_PAGE = 200;

export type RoomQuote = { seq: number; text: string };
/** A picture in a person's message. `id` is made by the server when the picture is uploaded (a UUID); the bytes stay in
 * private storage under the uploader's own prefix and are read through the rooms endpoint, members only. */
export type RoomImage = { id: string; mediaType: string; uploaderId: string };
/** A person's message, or an AI's (batch 4): a teammate someone brought, or the host's teacher, with whose it is. */
export type RoomMessage = {
  seq: number; id: string; at: string; kind: "human";
  userId: string; nickname: string; text: string; clientId: string; quote?: RoomQuote; images?: RoomImage[];
} | {
  seq: number; id: string; at: string; kind: "ai";
  turnId?: string; speaker: string; name: string; ownerId: string; ownerNickname: string; text: string;
};
/** What an AI noted about the learner who brought it (its state block), sent to that learner only (batch 5 merges it
 * into their roster, marked as coming from a room). */
export type RoomMemory = { seq: number; speaker: string; state: string; at: string };

export type ClientFrame =
  | { type: "hello"; after: number }
  /** `images`: ids of pictures the sender has uploaded; the text may then be empty. */
  | { type: "say"; clientId: string; text: string; quote?: RoomQuote; images?: string[] }
  /** The sender's own teammates (and, for the host, "teacher") that stay quiet: they speak only when @-named. Replaces the earlier list. */
  | { type: "quiet"; speakers: string[] }
  | { type: "cap"; perHour: RoomOwnerCap }
  | { type: "ping" };

export type ServerFrame =
  | { type: "cap"; ownerId: string; perHour: RoomOwnerCap }
  | { type: "welcome"; userId: string; status: "open" | "closed"; latest: number; online: string[]; quiet?: Record<string, string[]>; caps?: Record<string, RoomOwnerCap> }
  /** Whose teammates (or the host's teacher) are quiet now: the full list for that owner. */
  | { type: "quiet"; ownerId: string; speakers: string[] }
  | { type: "messages"; messages: RoomMessage[]; more: boolean }
  | { type: "message"; message: RoomMessage }
  | { type: "presence"; online: string[] }
  | { type: "closed" }
  | { type: "pong" }
  /** An AI is thinking (or stopped): the room shows who is about to speak. */
  | { type: "ai"; speaker: string | null; ownerId?: string; turnId?: string }
  | { type: "ai_finished"; turnId: string }
  /** Authoritative unresolved turns for this socket owner, restored on hello. */
  | { type: "ai_pending_snapshot"; turnIds: string[] }
  | { type: "memory"; items: RoomMemory[] }
  /** To one person: their AI could not speak (their credits ran out, or a failure), so the room went on without it. */
  | { type: "notice"; reason: "ai_quota" | "ai_pending" | "ai_failed"; speaker: string; turnId?: string }
  | { type: "notice"; reason: "owner_cap"; speaker: string; ownerId: string; perHour: number }
  | { type: "error"; reason: MultiplayerSocketError; clientId?: string };

export type MultiplayerSocketError = "invalid_frame" | "rate_limited" | "room_closed" | "room_log_full" | "text_too_long" | "image_missing";

/** Most ids a quiet list may hold (a member's teammates and the teacher). */
const QUIET_MAX = 12;
const CLIENT_ID = /^[A-Za-z0-9_-]{8,64}$/;
const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === "object" && !Array.isArray(value));
const keys = (value: Record<string, unknown>, allowed: readonly string[]) => Object.keys(value).every(key => allowed.includes(key));
const seq = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0;

/** A client frame, or null when it is malformed (a message that is merely too long is reported as such by the room). */
export function parseClientFrame(raw: unknown): ClientFrame | null {
  if (typeof raw !== "string" || raw.length > MULTIPLAYER_FRAME_MAX) return null;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!object(value)) return null;
  if (value.type === "ping") return keys(value, ["type"]) ? { type: "ping" } : null;
  if (value.type === "hello") return keys(value, ["type", "after"]) && seq(value.after) ? { type: "hello", after: Number(value.after) } : null;
  if (value.type === "cap") return keys(value, ["type", "perHour"]) && validRoomOwnerCap(value.perHour) ? { type: "cap", perHour: value.perHour } : null;
  if (value.type === "quiet") {
    return keys(value, ["type", "speakers"]) && Array.isArray(value.speakers) && value.speakers.length <= QUIET_MAX
      && value.speakers.every(id => typeof id === "string" && id.length > 0 && id.length <= 64) ? { type: "quiet", speakers: [...new Set(value.speakers as string[])] } : null;
  }
  if (value.type !== "say" || !keys(value, ["type", "clientId", "text", "quote", "images"]) || typeof value.clientId !== "string" || !CLIENT_ID.test(value.clientId)
    || typeof value.text !== "string") return null;
  const quote = value.quote;
  if (quote !== undefined && !(object(quote) && keys(quote, ["seq", "text"]) && seq(quote.seq) && Number(quote.seq) > 0
    && typeof quote.text === "string" && quote.text.trim().length > 0 && quote.text.length <= 600)) return null;
  const images = value.images;
  if (images !== undefined && !(Array.isArray(images) && images.length > 0 && images.length <= MULTIPLAYER_IMAGES_MAX
    && images.every(id => typeof id === "string" && ROOM_IMAGE_ID.test(id)) && new Set(images).size === images.length)) return null;
  return { type: "say", clientId: value.clientId, text: value.text, ...(quote ? { quote: quote as RoomQuote } : {}), ...(images ? { images: images as string[] } : {}) };
}
/** The text a person may send: trimmed, not empty, without control characters other than line breaks. */
export function messageText(text: string): string | null {
  const trimmed = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
  return trimmed ? trimmed : null;
}
export function parseServerFrame(raw: unknown): ServerFrame | null {
  if (typeof raw !== "string") return null;
  try { const value = JSON.parse(raw); return object(value) && typeof value.type === "string" ? value as ServerFrame : null; } catch { return null; }
}
