import type { CloudflareEnv } from "../types.ts";
import type { RoomAiNotification } from "./roomAiNotification.ts";
import type { RoomIdentity } from "./roomCore.ts";
import type { RoomCast } from "../../../shared/multiplayerRound.ts";

/** The Worker's side of a room's Durable Object: one object per room, addressed by the room's id. */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TICKET = /^[A-Za-z0-9]{16,64}$/;
export const roomsAvailable = (env: CloudflareEnv) => Boolean(env.MULTIPLAYER_ROOMS);
function stub(env: CloudflareEnv, roomId: string) {
  const namespace = env.MULTIPLAYER_ROOMS;
  if (!namespace) throw Object.assign(new Error("multiplayer_rooms_unbound"), { statusCode: 503, reason: "multiplayer_unavailable" });
  return namespace.get(namespace.idFromName(roomId));
}
async function post(env: CloudflareEnv, roomId: string, path: string, body: unknown = {}) {
  const response = await stub(env, roomId).fetch(`https://room${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!response.ok) throw Object.assign(new Error(`room_${path.slice(1)}_failed`), { statusCode: 503, reason: "multiplayer_unavailable" });
  return response.json() as Promise<Record<string, unknown>>;
}
export async function roomTicket(env: CloudflareEnv, roomId: string, identity: RoomIdentity, status: "open" | "closed", cast?: RoomCast): Promise<string> {
  const { ticket } = await post(env, roomId, "/ticket", { roomId, identity, status, ...(cast ? { cast } : {}) });
  if (typeof ticket !== "string") throw Object.assign(new Error("room_ticket_failed"), { statusCode: 503, reason: "multiplayer_unavailable" });
  return ticket;
}
/** Best-effort pushes to the live room; the database stays the authority (a ticket is only issued to a current member). */
export const roomEvict = (env: CloudflareEnv, roomId: string, userIds: string[]) => post(env, roomId, "/evict", { userIds }).catch(() => undefined);
export const roomClose = (env: CloudflareEnv, roomId: string) => post(env, roomId, "/close").catch(() => undefined);
/** Namespace only: persist who uploaded before writing, then confirm the registration survived the write. */
export async function roomImageUpload(env: CloudflareEnv, roomId: string, userId: string, imageId: string, phase: "begin" | "complete"): Promise<boolean> {
  return (await post(env, roomId, "/image-upload", { roomId, userId, imageId, phase })).ok === true;
}
/** Namespace-only completion signal. It carries no answer or public routing credentials. */
export const roomTaskFinished = (env: CloudflareEnv, notification: RoomAiNotification) => post(env, notification.roomId, "/task-finished", notification);
export const roomPurge = (env: CloudflareEnv, roomId: string) => post(env, roomId, "/purge");

/** GET /api/multiplayer-socket?room=&ticket= with an Upgrade header: handed to the room's object, which checks the ticket.
 * Query tickets must remain short-lived and single-use. Access logs must keep
 * redact_query_string=true (wrangler.jsonc) so these credentials never enter logs.
 * Routed before the API router, whose response localization must not touch a WebSocket upgrade. */
export async function handleMultiplayerSocket(request: Request, env: CloudflareEnv): Promise<Response> {
  const url = new URL(request.url), room = url.searchParams.get("room") || "", ticket = url.searchParams.get("ticket") || "";
  if (request.method !== "GET" || request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response(JSON.stringify({ reason: "websocket_required" }), { status: 426 });
  if (!UUID.test(room) || !TICKET.test(ticket) || !env.MULTIPLAYER_ROOMS) return new Response(JSON.stringify({ reason: "room_ticket_invalid" }), { status: 401 });
  return stub(env, room).fetch(new Request(`https://room/connect?ticket=${ticket}`, request));
}
export const MULTIPLAYER_SOCKET_PATH = "/api/multiplayer-socket";
