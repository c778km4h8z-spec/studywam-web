import type { SupabaseClient, User } from "@supabase/supabase-js";
import { MULTIPLAYER_LIMITS, MULTIPLAYER_REPORT_REASONS, INVITE_CODE_PATTERN, newInviteCode, normalizeInviteCode, retentionDaysFor,
  validNickname, validRoomTeacher, validRoomTeammates, validRoomTitle } from "../../../shared/multiplayer.ts";
import { multiplayerServerCopy as copy } from "../../../shared/copy/serverMultiplayer.ts";
import { MULTIPLAYER_IMAGE_MAX_BYTES, MULTIPLAYER_IMAGE_MEDIA_TYPES, ROOM_IMAGE_ID } from "../../../shared/multiplayerProtocol.ts";
import { isAllFreeProductMode } from "../../../shared/productMode.ts";
import { readProductMode } from "../../compat/_lib/product-mode.ts";
import type { RoomCast } from "../../../shared/multiplayerRound.ts";
import { loadEffectiveEntitlement } from "../../../cloudflare/compat/_lib/effective-entitlement.ts";
import { featureErrorResponse, parseBody, reject, reply } from "../feature-http.ts";
import { assertAccountActive, createWorkerSupabaseClient, requireVerifiedUser } from "../supabase.ts";
import { methodNotAllowed } from "../responses.ts";
import type { CloudflareEnv } from "../types.ts";
import { MULTIPLAYER_SOCKET_PATH, roomClose, roomEvict, roomImageUpload, roomsAvailable, roomTicket } from "../multiplayer/roomClient.ts";
import { looksLike, roomImageKey } from "../multiplayer/roomImages.ts";

/**
 * /api/multiplayer-rooms: invite-only rooms for playing together (docs/MULTIPLAYER_PLAN.md, batch 2). Every change goes
 * through one SQL function (supabase_multiplayer_rooms.sql), so capacity, membership and the host's rights are checked
 * atomically there; the Worker validates the inputs and decides the account's retention.
 * - GET: the rooms I am in (within my retention); GET ?id=: one room, members only.
 * - POST { action }: create, join, leave, remove, rotateInvite, close, report, block, unblock; ticket (batch 3) for the
 *   room's live connection; uploadImage and image (docs/ROOM_COMPOSER_PLAN.md, PR 2): a member's picture goes into the
 *   private conversations bucket under their own prefix, and any current member reads it back.
 */

export interface MultiplayerRoomOptions {
  getClient?: (env: CloudflareEnv) => SupabaseClient;
  requireUser?: (request: Request, client: SupabaseClient, env: CloudflareEnv) => Promise<User | { id: string }>;
  /** Max (also lifetime and developers) keeps rooms 90 days, everyone else 7. */
  retention?: (client: SupabaseClient, userId: string) => Promise<7 | 90>;
  assertActive?: (client: SupabaseClient, userId: string) => Promise<void>;
  inviteCode?: () => string;
  /** Whether the account may send pictures: the same plan rule as the study turns (canUploadImages). */
  canUploadImages?: (client: SupabaseClient, userId: string) => Promise<boolean>;
  /** The live rooms (Durable Objects); replaced in tests. */
  rooms?: { ticket: typeof roomTicket; evict: typeof roomEvict; close: typeof roomClose; imageUpload: typeof roomImageUpload };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MESSAGE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
/** Each refusal code from the SQL functions, as the learner sees it. */
const REFUSALS: Record<string, [number, string]> = {
  room_not_found: [404, copy.notFound], room_full: [409, copy.full], room_removed: [403, copy.removed], not_room_host: [403, copy.notHost],
  too_many_rooms: [429, copy.tooManyRooms], member_not_found: [404, copy.memberNotFound], invalid_member: [400, copy.badRequest],
  too_many_reports: [429, copy.tooManyReports], invite_code_taken: [503, copy.codeBusy],
};

export async function multiplayerRetention(client: SupabaseClient, userId: string): Promise<7 | 90> {
  if (isAllFreeProductMode(await readProductMode(client))) return 90;
  const [admin, entitlement] = await Promise.all([
    client.from("admin_users").select("user_id").eq("user_id", userId).maybeSingle(),
    loadEffectiveEntitlement(client, userId),
  ]);
  const developer = Boolean(admin.data || entitlement.row?.unlocked === true);
  return retentionDaysFor({ max: developer || ["max", "lifetime"].includes(entitlement.effectivePlanKey) });
}

export async function accountCanUploadImages(client: SupabaseClient, userId: string): Promise<boolean> {
  if (isAllFreeProductMode(await readProductMode(client))) return true;
  return (await loadEffectiveEntitlement(client, userId)).canUploadImages === true;
}
const IMAGE_BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
/** Largest base64 text of an image of MULTIPLAYER_IMAGE_MAX_BYTES. */
const IMAGE_BASE64_MAX = Math.ceil(MULTIPLAYER_IMAGE_MAX_BYTES / 3) * 4;
const IMAGE_TYPES: readonly string[] = MULTIPLAYER_IMAGE_MEDIA_TYPES;

/** Everyone in the room as its AI turns need them (batch 4): each member's full teammate profiles (the members only see
 * the public card) and the host's teacher. Read with the service role; the host first, then by joining time. */
export async function loadRoomCast(client: SupabaseClient, room: { id: string; title: string; hostId: string; teacher: unknown }): Promise<RoomCast | undefined> {
  const { data, error } = await client.from("multiplayer_room_members").select("user_id,nickname,role,teammates,joined_at")
    .eq("room_id", room.id).is("left_at", null).is("removed_at", null);
  if (error || !Array.isArray(data) || !validRoomTeacher(room.teacher)) return undefined;
  const members = (data as { user_id: string; nickname: string; role: "host" | "member"; teammates: unknown; joined_at: string }[])
    .sort((a, b) => Number(b.role === "host") - Number(a.role === "host") || Date.parse(a.joined_at) - Date.parse(b.joined_at))
    .map(row => ({ userId: row.user_id, nickname: row.nickname, role: row.role, teammates: validRoomTeammates(row.teammates) ? row.teammates : [] }));
  return { title: room.title, hostId: room.hostId, teacher: room.teacher, members };
}

/** Missing tables or functions (the migration has not run): the feature is simply unavailable. */
const missingSchema = (error: { code?: string; message?: string }) =>
  ["42P01", "42883", "PGRST202", "PGRST205"].includes(String(error.code)) || /does not exist|Could not find the function/i.test(error.message || "");

export function createMultiplayerRoomHandler(options: MultiplayerRoomOptions = {}) {
  const getClient = options.getClient || createWorkerSupabaseClient;
  const requireUser = options.requireUser || requireVerifiedUser;
  const retention = options.retention || multiplayerRetention;
  const assertActive = options.assertActive || assertAccountActive;
  const canUploadImages = options.canUploadImages || accountCanUploadImages;
  const inviteCode = options.inviteCode || (() => newInviteCode());
  const rooms = options.rooms || { ticket: roomTicket, evict: roomEvict, close: roomClose, imageUpload: roomImageUpload };
  return async (request: Request, env: CloudflareEnv): Promise<Response> => {
    if (!["GET", "POST"].includes(request.method)) return methodNotAllowed(["GET", "POST"]);
    try {
      const client = getClient(env);
      const user = await requireUser(request, client, env);
      const rpc = async (name: string, args: Record<string, unknown>): Promise<Record<string, any>> => {
        const { data, error } = await client.rpc(name, args);
        if (error) {
          if (missingSchema(error)) reject(503, "multiplayer_unavailable", copy.unavailable);
          throw error;
        }
        const result = (Array.isArray(data) ? data[0] : data) as Record<string, any> | null;
        if (!result || typeof result !== "object") throw new Error("multiplayer_invalid_response");
        if (result.ok !== true) {
          const [status, message] = REFUSALS[result.reason] || [400, copy.badRequest];
          reject(status, String(result.reason || "multiplayer_refused"), message);
        }
        return result;
      };
      if (request.method === "GET") {
        const id = new URL(request.url).searchParams.get("id");
        if (id === null) return reply(200, { rooms: (await rpc("list_multiplayer_rooms", { p_user_id: user.id })).rooms });
        if (!UUID.test(id)) reject(400, "invalid_room_id", copy.badRequest);
        return reply(200, { room: (await rpc("get_multiplayer_room", { p_user_id: user.id, p_room_id: id })).room });
      }

      const body = await parseBody(request);
      const action = body.action, roomId = body.roomId;
      const needRoom = () => { if (!UUID.test(String(roomId))) reject(400, "invalid_room_id", copy.badRequest); return String(roomId); };
      const needMember = (value: unknown) => { if (!UUID.test(String(value))) reject(400, "invalid_member", copy.badRequest); return String(value); };
      // Joining or opening a room is closed to a banned account; leaving and reporting stay possible.
      if (action === "create" || action === "join") {
        await assertActive(client, user.id);
        if (!validNickname(body.nickname)) reject(400, "invalid_nickname", copy.badNickname);
        if (!validRoomTeammates(body.teammates)) reject(400, "invalid_room", copy.badRequest);
        const days = await retention(client, user.id);
        if (action === "join") {
          const code = normalizeInviteCode(body.code);
          if (!INVITE_CODE_PATTERN.test(code)) reject(404, "room_not_found", copy.notFound);
          return reply(200, { room: (await rpc("join_multiplayer_room", { p_user_id: user.id, p_code: code, p_nickname: body.nickname.trim(),
            p_teammates: body.teammates, p_retention_days: days, p_max_people: MULTIPLAYER_LIMITS.people })).room });
        }
        if (!validRoomTitle(body.title) || !validRoomTeacher(body.teacher)) reject(400, "invalid_room", copy.badRequest);
        // A code already taken is rare (32^6 codes); a few fresh tries settle it.
        for (let attempt = 0; ; attempt++) {
          try {
            return reply(201, { room: (await rpc("create_multiplayer_room", { p_user_id: user.id, p_title: body.title.trim(), p_code: inviteCode(),
              p_teacher: body.teacher, p_nickname: body.nickname.trim(), p_teammates: body.teammates, p_retention_days: days,
              p_max_hosted: MULTIPLAYER_LIMITS.hostedOpenRooms })).room });
          } catch (error) { if ((error as { reason?: string }).reason !== "invite_code_taken" || attempt >= 4) throw error; }
        }
      }
      switch (action) {
        // A ticket to open the room's live connection (batch 3): issued by the room's object to a current member only.
        case "ticket": {
          const room = (await rpc("get_multiplayer_room", { p_user_id: user.id, p_room_id: needRoom() })).room;
          const me = (room.members as { userId: string; nickname: string; role: "host" | "member" }[]).find(member => member.userId === user.id);
          if (!me) reject(404, "room_not_found", copy.notFound);
          if (!roomsAvailable(env)) reject(503, "multiplayer_unavailable", copy.unavailable);
          const ticket = await rooms.ticket(env, room.id, { userId: me!.userId, nickname: me!.nickname, role: me!.role }, room.status,
            await loadRoomCast(client, room).catch(() => undefined));
          return reply(200, { ticket, socket: `${MULTIPLAYER_SOCKET_PATH}?room=${room.id}&ticket=${ticket}` });
        }
        // A picture for the next message: stored under the sender's own prefix, so an account's deletion takes it along.
        case "uploadImage": {
          const id = needRoom(), room = (await rpc("get_multiplayer_room", { p_user_id: user.id, p_room_id: id })).room;
          if (!(room.members as { userId: string }[]).some(member => member.userId === user.id)) reject(404, "room_not_found", copy.notFound);
          if (room.status !== "open") reject(409, "room_closed", copy.roomClosed);
          if (!await canUploadImages(client, user.id)) reject(403, "images_locked", copy.imagesNotAllowed);
          if (typeof body.mediaType !== "string" || !IMAGE_TYPES.includes(body.mediaType)) reject(400, "invalid_image", copy.imageType);
          if (typeof body.data !== "string" || !body.data || !IMAGE_BASE64.test(body.data)) reject(400, "invalid_image", copy.imageType);
          if (body.data.length > IMAGE_BASE64_MAX) reject(413, "image_too_large", copy.imageTooLarge);
          const bucket = env.R2_CONVERSATIONS;
          if (!bucket) reject(503, "multiplayer_unavailable", copy.imagesUnavailable);
          let bytes: Uint8Array;
          try { bytes = Uint8Array.from(atob(body.data), character => character.charCodeAt(0)); } catch { return reject(400, "invalid_image", copy.imageType); }
          if (!bytes.length || bytes.length > MULTIPLAYER_IMAGE_MAX_BYTES) reject(413, "image_too_large", copy.imageTooLarge);
          if (!looksLike(body.mediaType, bytes)) reject(400, "invalid_image", copy.imageType);
          if (!roomsAvailable(env)) reject(503, "multiplayer_unavailable", copy.imagesUnavailable);
          const imageId = crypto.randomUUID(), key = roomImageKey(user.id, id, imageId);
          if (!await rooms.imageUpload(env, id, user.id, imageId, "begin")) reject(409, "room_closed", copy.roomClosed);
          try {
            await bucket!.put(key, bytes, { httpMetadata: { contentType: body.mediaType, cacheControl: "private, max-age=3600" },
              customMetadata: { account_id: user.id, room_id: id, kind: "multiplayer-image", content_type: body.mediaType, byte_size: String(bytes.length) } });
            // Purged or closed while R2 was writing: remove these bytes instead of leaving an untracked upload.
            if (!await rooms.imageUpload(env, id, user.id, imageId, "complete")) throw new Error("room_image_upload_expired");
          } catch {
            await bucket!.delete(key).catch(() => console.error("[multiplayer] image_upload_cleanup_failed"));
            reject(503, "r2_write_failed", copy.imagesUnavailable);
          }
          return reply(200, { id: imageId });
        }
        // A picture back, to a current member of the room only (the key holds the room's id, so no other room's pictures are reachable).
        case "image": {
          const id = needRoom(), uploader = needMember(body.uploaderId);
          const room = (await rpc("get_multiplayer_room", { p_user_id: user.id, p_room_id: id })).room;
          if (!(room.members as { userId: string }[]).some(member => member.userId === user.id)) reject(404, "room_not_found", copy.notFound);
          if (!ROOM_IMAGE_ID.test(String(body.imageId))) reject(400, "invalid_image", copy.imageNotFound);
          if (!env.R2_CONVERSATIONS) reject(503, "multiplayer_unavailable", copy.imagesUnavailable);
          const object = await env.R2_CONVERSATIONS!.get(roomImageKey(uploader, id, String(body.imageId)));
          const type = object?.httpMetadata?.contentType;
          if (!object || object.customMetadata?.room_id !== id || object.customMetadata?.account_id !== uploader || !type || !IMAGE_TYPES.includes(type)) reject(404, "image_not_found", copy.imageNotFound);
          return new Response(object!.body, { status: 200, headers: { "Content-Type": type!, "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" } });
        }
        case "leave": {
          const room = needRoom();
          const before = await client.rpc("get_multiplayer_room", { p_user_id: user.id, p_room_id: room });
          await rpc("leave_multiplayer_room", { p_user_id: user.id, p_room_id: room });
          // The live room hears of it at once; the host leaving closes it for everyone.
          if (roomsAvailable(env)) {
            await rooms.evict(env, room, [user.id]);
            if ((before.data as { room?: { hostId?: string } } | null)?.room?.hostId === user.id) await rooms.close(env, room);
          }
          return reply(200, { ok: true });
        }
        case "remove": {
          const room = needRoom(), member = needMember(body.userId);
          const result = await rpc("remove_multiplayer_member", { p_user_id: user.id, p_room_id: room, p_member_id: member });
          if (roomsAvailable(env)) await rooms.evict(env, room, [member]);
          return reply(200, { room: result.room });
        }
        case "close": {
          const room = needRoom(), result = await rpc("close_multiplayer_room", { p_user_id: user.id, p_room_id: room });
          if (roomsAvailable(env)) await rooms.close(env, room);
          return reply(200, { room: result.room });
        }
        case "rotateInvite": {
          const room = needRoom();
          for (let attempt = 0; ; attempt++) {
            try { return reply(200, { room: (await rpc("rotate_multiplayer_invite", { p_user_id: user.id, p_room_id: room, p_code: inviteCode() })).room }); }
            catch (error) { if ((error as { reason?: string }).reason !== "invite_code_taken" || attempt >= 4) throw error; }
          }
        }
        case "report": {
          const reported = body.userId === undefined || body.userId === null ? null : needMember(body.userId);
          const detail = body.detail === undefined ? "" : body.detail;
          if (!MULTIPLAYER_REPORT_REASONS.includes(body.reason) || typeof detail !== "string" || detail.length > MULTIPLAYER_LIMITS.reportDetail
            || body.messageId !== undefined && !MESSAGE_ID.test(String(body.messageId))) reject(400, "invalid_report", copy.badRequest);
          await rpc("report_multiplayer_member", { p_user_id: user.id, p_room_id: needRoom(), p_reported_id: reported, p_reason: body.reason,
            p_detail: detail.trim(), p_message_id: body.messageId ?? null });
          return reply(200, { ok: true });
        }
        case "block": case "unblock":
          await rpc("set_multiplayer_block", { p_user_id: user.id, p_other_id: needMember(body.userId), p_blocked: action === "block" });
          return reply(200, { ok: true });
      }
      return reject(400, "invalid_action", copy.badRequest);
    } catch (error) { return featureErrorResponse(error); }
  };
}

export const handleMultiplayerRoomRequest = createMultiplayerRoomHandler();
