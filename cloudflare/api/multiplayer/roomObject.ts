import type { CloudflareEnv } from "../types.ts";
import { workerClient } from "../jobs/legacy-runtime.ts";
import { bucketRoomImages, type RoomImagePorts } from "./roomImages.ts";
import { RoomCore, type RoomAiPorts, type RoomIdentity, type RoomSocket, type RoomStorage } from "./roomCore.ts";
import { historySearchEnabled, indexRoomMessage } from "../history/index.ts";
import { studyTaskPorts } from "../teammates/roundService.ts";
import { validNickname, validRoomTeacher, validRoomTeammates } from "../../../shared/multiplayer.ts";
import { validRoomAiNotification, type RoomAiNotificationTarget } from "./roomAiNotification.ts";
import { ROOM_IMAGE_ID } from "../../../shared/multiplayerProtocol.ts";
import type { RoomCast } from "../../../shared/multiplayerRound.ts";

/** The Durable Object behind one multiplayer room: the platform glue around RoomCore. Sockets use the hibernation API,
 * so an idle room costs nothing while people stay connected. Its routes are reachable only through the namespace
 * (roomClient.ts), never from the public internet. */

type HibernatingSocket = WebSocket & { serializeAttachment(value: unknown): void; deserializeAttachment(): unknown };
export type RoomState = { storage: RoomStorage; acceptWebSocket(socket: WebSocket, tags?: string[]): void; getWebSockets(tag?: string): HibernatingSocket[] };
declare const WebSocketPair: new () => Record<0 | 1, HibernatingSocket>;

const OPEN = 1;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const validIdentity = (value: unknown): value is RoomIdentity => {
  const item = value as RoomIdentity;
  return Boolean(item && typeof item.userId === "string" && typeof item.nickname === "string" && (item.role === "host" || item.role === "member"));
};

function validRoomCast(value: unknown): value is RoomCast {
  const cast = value as RoomCast;
  return Boolean(cast && typeof cast.title === "string" && typeof cast.hostId === "string" && validRoomTeacher(cast.teacher) && Array.isArray(cast.members)
    && cast.members.length <= 4 && cast.members.every(member => member && typeof member.userId === "string" && validNickname(member.nickname)
      && (member.role === "host" || member.role === "member") && validRoomTeammates(member.teammates)));
}

/** Records the room's last activity for its retention (at most every few minutes, see RoomCore). */
export async function touchRoom(env: CloudflareEnv, roomId: string, at: Date): Promise<void> {
  const { error } = await workerClient(env).from("multiplayer_rooms").update({ last_activity_at: at.toISOString() }).eq("id", roomId);
  if (error) throw error;
}

export class MultiplayerRoom {
  readonly core: RoomCore;
  private state: RoomState;
  private ai: RoomAiPorts;
  constructor(state: RoomState, env: CloudflareEnv, options: { touch?: (roomId: string, at: Date) => Promise<void>; ai?: RoomAiPorts; images?: RoomImagePorts; taskPorts?: typeof studyTaskPorts } = {}) {
    this.state = state;
    // Each AI's reply task runs on its owner's account, through the same submit and status as the browser's turns.
    type TargetContext = { current?: { jobId: string; notification: RoomAiNotificationTarget } };
    const owners = new Map<string, { tasks: ReturnType<typeof studyTaskPorts>; context: TargetContext }>();
    const tasks = (ownerId: string, jobId: string, notification?: RoomAiNotificationTarget) => {
      let owner = owners.get(ownerId);
      if (!owner) {
        const context: TargetContext = {};
        owner = { context, tasks: (options.taskPorts || studyTaskPorts)(env, ownerId, { singleCheck: true, followHeldTask: false,
          // Keep the owner's auth/admission cache across turns. A late old dispatch can never inherit a new task's target.
          roomNotification: taskId => context.current?.jobId === taskId ? context.current.notification : undefined }) };
        owners.set(ownerId, owner);
      }
      if (notification) owner.context.current = { jobId, notification };
      return owner.tasks;
    };
    this.ai = options.ai || { submit: (ownerId, body, notification) => tasks(ownerId, String(body.jobId), notification).submit(body),
      waitFor: (ownerId, jobId, notification) => tasks(ownerId, jobId, notification).waitFor(jobId) };
    this.core = new RoomCore(state.storage, () => state.getWebSockets().filter(socket => socket.readyState === OPEN).map(socket => this.socket(socket)),
      { touch: options.touch || ((roomId, at) => touchRoom(env, roomId, at)),
        ...(historySearchEnabled(env) ? { indexMessage: (roomId, cast, message) => indexRoomMessage(env.STUDY_DB!, roomId, cast, message) } : {}),
        // Pictures live in the private conversations bucket (roomImages.ts); without the binding a room takes none.
        images: options.images || (env.R2_CONVERSATIONS ? bucketRoomImages(env.R2_CONVERSATIONS) : undefined) });
  }
  private socket(socket: HibernatingSocket): RoomSocket {
    return { connection: socket, identity: socket.deserializeAttachment() as RoomIdentity, send: text => socket.send(text), close: (code, reason) => socket.close(code, reason) };
  }
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/connect") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return json(426, { reason: "websocket_required" });
      const identity = await this.core.redeemTicket(url.searchParams.get("ticket") || "");
      if (!identity) return json(401, { reason: "room_ticket_invalid" });
      const pair = new WebSocketPair(), client = pair[0], server = pair[1];
      this.state.acceptWebSocket(server, [identity.userId]);
      server.serializeAttachment(identity);
      await this.core.connected(this.socket(server));
      return new Response(null, { status: 101, webSocket: client } as ResponseInit);
    }
    if (request.method !== "POST") return json(405, { reason: "method_not_allowed" });
    const body = await request.json().catch(() => null) as Record<string, any> | null;
    switch (url.pathname) {
      case "/ticket":
        if (typeof body?.roomId !== "string" || !validIdentity(body.identity) || !["open", "closed"].includes(body.status)
          || body.cast !== undefined && !validRoomCast(body.cast)) return json(400, { reason: "invalid_ticket_request" });
        try { return json(200, { ticket: await this.core.issueTicket(body.roomId, body.identity, body.status, body.cast) }); }
        catch (cause) { if ((cause as { reason?: string }).reason === "room_purged") return json(410, { reason: "room_purged" }); throw cause; }
      case "/task-finished":
        if (!validRoomAiNotification(body)) return json(400, { reason: "invalid_task_notification" });
        return json(200, { ok: await this.core.taskFinished(body) });
      case "/image-upload":
        if (typeof body?.roomId !== "string" || typeof body.userId !== "string" || !ROOM_IMAGE_ID.test(body.imageId)
          || !["begin", "complete"].includes(body.phase)) return json(400, { reason: "invalid_image_upload" });
        return json(200, { ok: await this.core.imageUpload(body.roomId, body.userId, body.imageId, body.phase) });
      case "/evict":
        if (!Array.isArray(body?.userIds) || !body.userIds.every((id: unknown) => typeof id === "string")) return json(400, { reason: "invalid_evict" });
        await this.core.evict(body.userIds);
        return json(200, { ok: true });
      case "/close": await this.core.close(); return json(200, { ok: true });
      case "/purge": await this.core.purge(); return json(200, { ok: true });
    }
    return json(404, { reason: "not_found" });
  }
  async webSocketMessage(socket: HibernatingSocket, message: string | ArrayBuffer): Promise<void> {
    await this.core.message(this.socket(socket), typeof message === "string" ? message : null);
  }
  async webSocketClose(socket: HibernatingSocket, code: number): Promise<void> {
    try { socket.close(code === 1005 || code === 1006 ? 1000 : code, "closed"); } catch { /* already closed */ }
    this.core.disconnected();
  }
  async webSocketError(): Promise<void> { this.core.disconnected(); }
  /** AI turns, one per alarm; without them, the self-expiry (see ROOM_SELF_EXPIRY_MS). */
  async alarm(): Promise<void> { await this.core.alarm(this.ai); }
}
