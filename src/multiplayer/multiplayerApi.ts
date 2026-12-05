import { fetchWithAuthRetry, type AuthSessionGetter } from "../auth/sessionRequest.ts";
import type { RoomSummary, RoomTeammate, RoomView, MultiplayerReportReason } from "../../shared/multiplayer.ts";
import type { TeacherBotProfile } from "../../shared/botProfiles.ts";

/** The rooms endpoint (/api/multiplayer-rooms): list, read, create and join, and the members' actions. */
export type MultiplayerAuth = { accessToken: string; getSession?: AuthSessionGetter };
export class MultiplayerError extends Error {
  readonly status: number; readonly reason: string;
  constructor(status: number, reason: string, message: string) { super(message); this.status = status; this.reason = reason; }
}
const ENDPOINT = "/api/multiplayer-rooms";

async function call<T>(auth: MultiplayerAuth, init: { method: "GET" | "POST"; query?: string; body?: Record<string, unknown> }): Promise<T> {
  const response = await fetchWithAuthRetry(`${ENDPOINT}${init.query || ""}`, { accessToken: auth.accessToken, getSession: auth.getSession, method: init.method,
    ...(init.body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body) } : {}) });
  const data = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) throw new MultiplayerError(response.status, String(data?.reason || "multiplayer_failed"), typeof data?.error === "string" ? data.error : "");
  return data as T;
}
const post = <T,>(auth: MultiplayerAuth, body: Record<string, unknown>) => call<T>(auth, { method: "POST", body });

export const listRooms = (auth: MultiplayerAuth) => call<{ rooms: RoomSummary[] }>(auth, { method: "GET" }).then(data => data.rooms);
export const getRoom = (auth: MultiplayerAuth, id: string) => call<{ room: RoomView }>(auth, { method: "GET", query: `?id=${encodeURIComponent(id)}` }).then(data => data.room);
export const createRoom = (auth: MultiplayerAuth, input: { title: string; nickname: string; teacher: TeacherBotProfile; teammates: RoomTeammate[] }) =>
  post<{ room: RoomView }>(auth, { action: "create", ...input }).then(data => data.room);
export const joinRoom = (auth: MultiplayerAuth, input: { code: string; nickname: string; teammates: RoomTeammate[] }) =>
  post<{ room: RoomView }>(auth, { action: "join", ...input }).then(data => data.room);
export const roomTicket = (auth: MultiplayerAuth, roomId: string) => post<{ ticket: string; socket: string }>(auth, { action: "ticket", roomId });
export const leaveRoom = (auth: MultiplayerAuth, roomId: string) => post<{ ok: true }>(auth, { action: "leave", roomId });
export const closeRoom = (auth: MultiplayerAuth, roomId: string) => post<{ room: RoomView }>(auth, { action: "close", roomId }).then(data => data.room);
export const removeMember = (auth: MultiplayerAuth, roomId: string, userId: string) => post<{ room: RoomView }>(auth, { action: "remove", roomId, userId }).then(data => data.room);
export const rotateInvite = (auth: MultiplayerAuth, roomId: string) => post<{ room: RoomView }>(auth, { action: "rotateInvite", roomId }).then(data => data.room);
export const reportMember = (auth: MultiplayerAuth, input: { roomId: string; userId?: string; reason: MultiplayerReportReason; detail?: string; messageId?: string }) =>
  post<{ ok: true }>(auth, { action: "report", ...input });
export const setBlocked = (auth: MultiplayerAuth, userId: string, blocked: boolean) => post<{ ok: true }>(auth, { action: blocked ? "block" : "unblock", userId });
export const uploadImage = (auth: MultiplayerAuth, roomId: string, image: { mediaType: string; data: string }) =>
  post<{ id: string }>(auth, { action: "uploadImage", roomId, mediaType: image.mediaType, data: image.data }).then(data => data.id);
/** A picture's bytes (members only; the endpoint answers with the image itself, not JSON). */
export async function fetchImage(auth: MultiplayerAuth, ref: { roomId: string; uploaderId: string; imageId: string }): Promise<Blob> {
  const response = await fetchWithAuthRetry(ENDPOINT, { accessToken: auth.accessToken, getSession: auth.getSession, method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "image", roomId: ref.roomId, uploaderId: ref.uploaderId, imageId: ref.imageId }) });
  if (!response.ok) throw new MultiplayerError(response.status, "image_unavailable", "");
  return response.blob();
}
