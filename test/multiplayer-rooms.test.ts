import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { createMultiplayerRoomHandler, accountCanUploadImages } from "../cloudflare/api/handlers/multiplayer-rooms.ts";
import { expireMultiplayerRooms } from "../cloudflare/api/multiplayer/maintenance.ts";
import { newInviteCode, normalizeInviteCode, validNickname, INVITE_CODE_PATTERN } from "../shared/multiplayer.ts";
import { API_ROUTES } from "../cloudflare/api/routes.ts";

const users = ["a", "b", "c", "d", "e", "f"].map((letter, n) => `0000000${n + 1}-0000-4000-8000-00000000000${n + 1}`);
const [HOST, BEN, CLEO, DAN, EVE, FAY] = users;
const teacher = { id: "teacher", role: "teacher", name: "Ms Li", personality: "patient", speakingStyle: "", teachingStyle: "" };
const mate = (n: number) => ({ id: `mate-0000000${n}`, role: "classmate", name: `Mate ${n}`, personality: "curious", speakingStyle: "fast", baseline: "",
  strengths: "", weaknesses: "", learningPace: "", aptitude: "middle", gender: n % 2 ? "female" : "male" });

/** The real migration in PGlite; the handler talks to it through `rpc` exactly as through Supabase. */
/** The private conversations bucket as a map. */
function fakeBucket() {
  const objects = new Map<string, { bytes: Uint8Array; httpMetadata?: { contentType?: string; cacheControl?: string }; customMetadata?: Record<string, string> }>();
  const view = (key: string) => { const object = objects.get(key); return object ? { body: new Response(object.bytes as unknown as BodyInit).body, httpMetadata: object.httpMetadata, customMetadata: object.customMetadata } : null; };
  return { objects, get: async (key: string) => view(key), head: async (key: string) => view(key),
    put: async (key: string, value: any, options: any) => { objects.set(key, { bytes: new Uint8Array(value), ...options }); },
    delete: async (keys: string | string[]) => { for (const key of [keys].flat()) objects.delete(key); },
    list: async ({ prefix = "", limit = 1000 }: { prefix?: string; limit?: number }) => ({ objects: [...objects.keys()].filter(key => key.startsWith(prefix)).slice(0, limit).map(key => ({ key })), truncated: false }) };
}
async function fixture(options: { retention?: Record<string, 7 | 90>; banned?: string[]; live?: boolean; noImages?: string[]; bucket?: boolean; completeUpload?: () => Promise<boolean>; beginUpload?: () => Promise<boolean>; realImageAccess?: boolean } = {}) {
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create table auth.users(id uuid primary key);
    insert into auth.users values ${users.map(id => `('${id}')`).join(",")};`);
  await db.exec(await readFile(new URL("../supabase_multiplayer_rooms.sql", import.meta.url), "utf8"));
  // The one table read the Worker does itself (the room's cast for the live room), over the same database.
  const from = (table: string) => {
    let columns = "*";
    const filters: string[] = [], values: unknown[] = [];
    const builder: any = {
      select: (cols: string) => { columns = cols; return builder; },
      eq: (column: string, value: unknown) => { values.push(value); filters.push(`${column} = $${values.length}`); return builder; },
      is: (column: string, value: null) => { filters.push(`${column} is ${value === null ? "null" : "not null"}`); return builder; },
      then: (resolve: any, reject: any) => db.query(`select ${columns} from public.${table}${filters.length ? ` where ${filters.join(" and ")}` : ""}`, values)
        .then(result => ({ data: result.rows, error: null }), error => ({ data: null, error })).then(resolve, reject),
    };
    return builder;
  };
  const client: any = { from, rpc: async (name: string, args: Record<string, unknown>) => {
    const keys = Object.keys(args);
    try {
      const result = await db.query<{ result: unknown }>(`select public.${name}(${keys.map((key, i) => `${key} => $${i + 1}`).join(", ")}) as result`,
        keys.map(key => args[key] !== null && typeof args[key] === "object" ? JSON.stringify(args[key]) : args[key]));
      return { data: result.rows[0].result, error: null };
    } catch (error) { return { data: null, error: { message: (error as Error).message, code: (error as { code?: string }).code } }; }
  } };
  let codes = 0;
  const handler = createMultiplayerRoomHandler({ getClient: () => client, requireUser: async request => ({ id: request.headers.get("x-user")! }),
    retention: async (_client, userId) => options.retention?.[userId] ?? 7,
    ...(options.realImageAccess ? {} : { canUploadImages: async (_client: any, userId: string) => !options.noImages?.includes(userId) }),
    assertActive: async (_client, userId) => { if (options.banned?.includes(userId)) throw Object.assign(new Error("banned"), { statusCode: 403, reason: "account_banned" }); },
    inviteCode: () => `ABC${["DEF", "GHJ", "KLM", "NPQ", "RST", "UVW", "XYZ"][codes++ % 7]}`,
    rooms: { ticket: async (_env, roomId, identity, status, cast) => { live.push(`ticket ${roomId} ${identity.userId} ${identity.nickname} ${identity.role} ${status}`); casts.push(cast); return "t".repeat(32); },
      imageUpload: async (_env, roomId, userId, imageId, phase) => {
        registrations.push({ roomId, userId, imageId, phase });
        return phase === "begin" ? await (options.beginUpload?.() ?? true) : await (options.completeUpload?.() ?? true);
      },
      evict: async (_env, roomId, userIds) => { live.push(`evict ${roomId} ${userIds.join(",")}`); return undefined; },
      close: async (_env, roomId) => { live.push(`close ${roomId}`); return undefined; } } });
  const live: string[] = [], casts: unknown[] = [], registrations: { roomId: string; userId: string; imageId: string; phase: string }[] = [];
  const bucket = fakeBucket();
  const env = { ...(options.live === false ? {} : { MULTIPLAYER_ROOMS: {} }), ...(options.bucket === false ? {} : { R2_CONVERSATIONS: bucket }) };
  const raw = (user: string, body?: Record<string, unknown>, query = "") => handler(new Request(`https://studywam.test/api/multiplayer-rooms${query}`, { method: body ? "POST" : "GET",
      headers: { "x-user": user, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }), env as any);
  const call = async (user: string, body?: Record<string, unknown>, query = "") => {
    const response = await raw(user, body, query);
    return { status: response.status, body: await response.json() as any };
  };
  const create = (user = HOST, extra: Record<string, unknown> = {}) => call(user, { action: "create", title: "Fractions", nickname: "Host", teacher, teammates: [mate(1)], ...extra });
  const join = (user: string, code: string, extra: Record<string, unknown> = {}) => call(user, { action: "join", code, nickname: `N${user.slice(7, 8)}`, teammates: [mate(2), mate(3)], ...extra });
  return { db, client, call, raw, create, join, live, casts, bucket, registrations };
}

test("The route is registered for GET and POST", () => {
  assert.deepEqual(API_ROUTES.find(route => route.name === "multiplayer-rooms")?.methods, ["GET", "POST"]);
});

test("Invite codes have no look-alike characters; nicknames cannot be an email or a phone number", () => {
  for (let n = 0; n < 50; n++) assert.match(newInviteCode(), INVITE_CODE_PATTERN);
  assert.equal(newInviteCode(() => new Uint8Array([0, 31, 32, 255, 8, 14])), "A9A9JQ");
  assert.equal(normalizeInviteCode(" abc-def "), "ABCDEF");
  assert.equal(validNickname("Annie"), true);
  for (const bad of ["", "   ", "a".repeat(21), "me@school.edu", "138 1234 5678", "line\nbreak"]) assert.equal(validNickname(bad), false, bad);
});

test("Create a room and join it by code: members see nicknames and teammates' public card only", async () => {
  const { create, join, call } = await fixture();
  const created = await create();
  assert.equal(created.status, 201);
  const room = created.body.room;
  assert.equal(room.inviteCode, "ABCDEF");
  assert.deepEqual(room.members.map((member: any) => [member.role, member.nickname]), [["host", "Host"]]);
  const joined = await join(BEN, "abc-def");
  assert.equal(joined.status, 200);
  assert.equal(joined.body.room.inviteCode, null, "Only the host sees the invite code");
  const member = joined.body.room.members.find((item: any) => item.userId === BEN);
  assert.deepEqual(member.teammates, [{ id: "mate-00000002", name: "Mate 2", gender: "male", personality: "curious" },
    { id: "mate-00000003", name: "Mate 3", gender: "female", personality: "curious" }], "No speaking style, aptitude or anything else");
  assert.ok(!JSON.stringify(joined.body).includes("@"), "No email anywhere");
  const seen = await call(BEN, undefined, `?id=${room.id}`);
  assert.equal(seen.body.room.members.length, 2);
  assert.equal((await call(CLEO, undefined, `?id=${room.id}`)).status, 404, "Not a member");
  const listed = await call(BEN);
  assert.deepEqual(listed.body.rooms.map((item: any) => [item.title, item.role, item.people]), [["Fractions", "member", 2]]);
});

test("A room holds four people; joining again only updates the member", async () => {
  const { create, join } = await fixture();
  const room = (await create()).body.room;
  for (const user of [BEN, CLEO, DAN]) assert.equal((await join(user, "ABCDEF")).status, 200);
  const full = await join(EVE, "ABCDEF");
  assert.equal(full.status, 409);
  assert.equal(full.body.reason, "room_full");
  const again = await join(BEN, "ABCDEF", { nickname: "Benny" });
  assert.equal(again.status, 200, "Already in: no capacity check");
  assert.equal(again.body.room.members.find((item: any) => item.userId === BEN).nickname, "Benny");
  assert.equal(room.members.length, 1);
});

test("Wrong inputs are refused before reaching the database", async () => {
  const { create, join, call } = await fixture();
  assert.equal((await create(HOST, { nickname: "me@x.com" })).body.reason, "invalid_nickname");
  assert.equal((await create(HOST, { teammates: [mate(1), mate(2), mate(3)] })).body.reason, "invalid_room", "At most two teammates");
  assert.equal((await create(HOST, { teammates: [{ ...mate(1), state: { memory: ["secret"] } }] })).body.reason, "invalid_room", "No memories go in");
  assert.equal((await create(HOST, { teacher: { ...teacher, memory: ["x"] } })).body.reason, "invalid_room");
  assert.equal((await join(BEN, "nope")).status, 404);
  assert.equal((await call(HOST, { action: "dance" })).body.reason, "invalid_action");
  assert.equal((await call(HOST, undefined, "?id=not-a-uuid")).status, 400);
});

test("Leaving, removing, closing and a new invite code", async () => {
  const { create, join, call } = await fixture();
  const room = (await create()).body.room;
  await join(BEN, "ABCDEF"); await join(CLEO, "ABCDEF");
  assert.equal((await call(BEN, { action: "remove", roomId: room.id, userId: CLEO })).body.reason, "not_room_host");
  const removed = await call(HOST, { action: "remove", roomId: room.id, userId: CLEO });
  assert.equal(removed.body.room.members.length, 2);
  assert.equal((await join(CLEO, "ABCDEF")).body.reason, "room_removed", "A removed member cannot come back");
  assert.equal((await call(BEN, { action: "leave", roomId: room.id })).status, 200);
  assert.equal((await call(BEN, undefined, `?id=${room.id}`)).status, 404);
  assert.equal((await join(BEN, "ABCDEF")).status, 200, "Someone who left may come back");
  const rotated = await call(HOST, { action: "rotateInvite", roomId: room.id });
  assert.equal(rotated.body.room.inviteCode, "ABCGHJ");
  assert.equal((await join(DAN, "ABCDEF")).status, 404, "The old code no longer works");
  assert.equal((await call(HOST, { action: "leave", roomId: room.id })).status, 200, "The host leaving closes the room");
  assert.equal((await join(DAN, "ABCGHJ")).status, 404);
});

test("A host may keep five open rooms at once", async () => {
  const { create, call } = await fixture();
  const ids: string[] = [];
  for (let n = 0; n < 5; n++) ids.push((await create()).body.room.id);
  assert.equal((await create()).body.reason, "too_many_rooms");
  await call(HOST, { action: "close", roomId: ids[0] });
  assert.equal((await create()).status, 201);
});

test("Blocking: neither can join the other's rooms; only people who shared a room can be blocked", async () => {
  const { create, join, call } = await fixture();
  const room = (await create()).body.room;
  await join(BEN, "ABCDEF");
  assert.equal((await call(HOST, { action: "block", userId: DAN })).body.reason, "member_not_found", "Never met");
  assert.equal((await call(HOST, { action: "block", userId: BEN })).status, 200);
  await call(HOST, { action: "remove", roomId: room.id, userId: BEN });
  await create(HOST, { title: "Second" });
  assert.equal((await join(BEN, "ABCGHJ")).body.reason, "room_not_found", "Blocked by the host: looks like no such room");
  const own = await create(BEN, { title: "Ben's" });
  assert.equal((await join(HOST, own.body.room.inviteCode)).body.reason, "room_not_found", "Nor the other way round");
  assert.equal((await call(HOST, { action: "unblock", userId: BEN })).status, 200);
  assert.equal((await join(HOST, own.body.room.inviteCode)).status, 200);
});

test("Reports: only about people in the same room, with a reason, at most twenty a day", async () => {
  const { create, join, call, db } = await fixture();
  const room = (await create()).body.room;
  await join(BEN, "ABCDEF");
  assert.equal((await call(BEN, { action: "report", roomId: room.id, userId: HOST, reason: "harassment", detail: "rude", messageId: "msg-1" })).status, 200);
  assert.equal((await call(BEN, { action: "report", roomId: room.id, reason: "spam" })).status, 200, "The room itself");
  assert.equal((await call(BEN, { action: "report", roomId: room.id, userId: DAN, reason: "spam" })).status, 404, "Not in the room");
  assert.equal((await call(DAN, { action: "report", roomId: room.id, userId: HOST, reason: "spam" })).status, 404, "Reporter not in the room");
  assert.equal((await call(BEN, { action: "report", roomId: room.id, userId: HOST, reason: "because" })).body.reason, "invalid_report");
  const rows = await db.query<{ reason: string; detail: string | null }>("select reason, detail from public.multiplayer_reports order by created_at");
  assert.deepEqual(rows.rows.map(row => [row.reason, row.detail]), [["harassment", "rude"], ["spam", null]]);
  for (let n = 0; n < 18; n++) await call(BEN, { action: "report", roomId: room.id, reason: "other" });
  assert.equal((await call(BEN, { action: "report", roomId: room.id, reason: "other" })).body.reason, "too_many_reports");
});

test("Retention: Max members see a room 90 days after its last activity, others 7; expired rooms are deleted", async () => {
  const { create, join, call, db, client } = await fixture({ retention: { [HOST]: 7, [BEN]: 90 } });
  const room = (await create()).body.room;
  await join(BEN, "ABCDEF");
  await db.query("update public.multiplayer_rooms set last_activity_at = now() - interval '10 days'");
  assert.deepEqual((await call(HOST)).body.rooms, [], "Free host: gone after 7 days");
  assert.equal((await call(BEN)).body.rooms.length, 1, "Max member: still there");
  assert.deepEqual(await expireMultiplayerRooms(client), { expired: 0, roomIds: [] }, "Kept for its longest-retention member");
  await db.query("update public.multiplayer_rooms set last_activity_at = now() - interval '91 days'");
  assert.deepEqual(await expireMultiplayerRooms(client), { expired: 1, roomIds: [room.id] });
  assert.equal((await db.query<{ n: number }>("select count(*)::int as n from public.multiplayer_room_members")).rows[0].n, 0, "Members go with the room");
});

test("A banned account cannot open or join a room", async () => {
  const { create, join } = await fixture({ banned: [BEN] });
  await create();
  const refused = await join(BEN, "ABCDEF");
  assert.equal(refused.status, 403);
  assert.equal(refused.body.reason, "account_banned");
});

test("Before the migration has run the feature is simply unavailable, and maintenance has nothing to do", async () => {
  const client: any = { rpc: async () => ({ data: null, error: { code: "PGRST202", message: "Could not find the function" } }) };
  const handler = createMultiplayerRoomHandler({ getClient: () => client, requireUser: async () => ({ id: HOST }) });
  const response = await handler(new Request("https://studywam.test/api/multiplayer-rooms"), {} as any);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).reason, "multiplayer_unavailable");
  assert.deepEqual(await expireMultiplayerRooms(client), { expired: 0, roomIds: [] });
});

test("The migration can run again; the browser has no rights on the tables or functions", async () => {
  const { db } = await fixture();
  await db.exec(await readFile(new URL("../supabase_multiplayer_rooms.sql", import.meta.url), "utf8"));
  const grants = await db.query<{ n: number }>(`select count(*)::int as n from information_schema.role_table_grants
    where table_name like 'multiplayer_%' and grantee in ('anon', 'authenticated', 'PUBLIC')`);
  assert.equal(grants.rows[0].n, 0);
  const execute = await db.query<{ n: number }>(`select count(*)::int as n from pg_proc p where p.proname like '%multiplayer%'
    and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))`);
  assert.equal(execute.rows[0].n, 0);
});

test("A ticket for the live room goes to current members only; leaving, removing and closing reach the live room", async () => {
  const { create, join, call, live } = await fixture();
  const room = (await create()).body.room;
  await join(BEN, "ABCDEF");
  const ticket = await call(BEN, { action: "ticket", roomId: room.id });
  assert.equal(ticket.status, 200);
  assert.equal(ticket.body.socket, `/api/multiplayer-socket?room=${room.id}&ticket=${"t".repeat(32)}`);
  assert.equal(live[0], `ticket ${room.id} ${BEN} N2 member open`, "Identity from the database, not from the request");
  assert.equal((await call(CLEO, { action: "ticket", roomId: room.id })).status, 404, "Not a member");
  await join(CLEO, "ABCDEF");
  await call(HOST, { action: "remove", roomId: room.id, userId: CLEO });
  await call(BEN, { action: "leave", roomId: room.id });
  await call(HOST, { action: "leave", roomId: room.id });
  assert.deepEqual(live.slice(1), [`evict ${room.id} ${CLEO}`, `evict ${room.id} ${BEN}`, `evict ${room.id} ${HOST}`, `close ${room.id}`], "The host leaving closes the live room");
  const second = (await create(HOST, { title: "Two" })).body.room;
  await call(HOST, { action: "close", roomId: second.id });
  assert.equal(live.at(-1), `close ${second.id}`);
});

test("Without the live-room binding a ticket is unavailable, and the rest still works", async () => {
  const { create, call, live } = await fixture({ live: false });
  const room = (await create()).body.room;
  assert.equal((await call(HOST, { action: "ticket", roomId: room.id })).body.reason, "multiplayer_unavailable");
  assert.equal((await call(HOST, { action: "close", roomId: room.id })).status, 200);
  assert.deepEqual(live, []);
});

test("Expired rooms' live content is purged; a failed purge does not stop the rest", async () => {
  const { create, db, client } = await fixture();
  const one = (await create()).body.room, two = (await create(HOST, { title: "Two" })).body.room;
  await db.query("update public.multiplayer_rooms set last_activity_at = now() - interval '8 days'");
  const purged: string[] = [];
  const result = await expireMultiplayerRooms(client, async roomId => { purged.push(roomId); if (roomId === one.id) throw new Error("down"); });
  assert.equal(result.expired, 2);
  assert.deepEqual(purged.sort(), [one.id, two.id].sort());
});

test("The ticket gives the live room its cast: members in order with their full teammates, and the host's teacher", async () => {
  const { create, join, call, casts } = await fixture();
  const room = (await create()).body.room;
  await join(BEN, "ABCDEF");
  await call(BEN, { action: "ticket", roomId: room.id });
  const cast = casts[0] as any;
  assert.equal(cast.title, "Fractions");
  assert.equal(cast.hostId, HOST);
  assert.deepEqual(cast.teacher, teacher);
  assert.deepEqual(cast.members.map((member: any) => [member.userId, member.role, member.teammates.map((mate: any) => mate.id)]),
    [[HOST, "host", ["mate-00000001"]], [BEN, "member", ["mate-00000002", "mate-00000003"]]]);
  assert.equal(cast.members[1].teammates[0].speakingStyle, "fast", "The full persona, which the members themselves never see");
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const upload = (room: string, extra: Record<string, unknown> = {}) => ({ action: "uploadImage", roomId: room, mediaType: "image/png", data: PNG.toString("base64"), ...extra });

test("Uploading a picture: a member's, under their own prefix with the room in the key, a UUID back", async () => {
  const { create, join, call, bucket } = await fixture();
  const room = (await create()).body.room;
  await join(BEN, "ABCDEF");
  const done = await call(BEN, upload(room.id));
  assert.equal(done.status, 200);
  assert.match(done.body.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const stored = bucket.objects.get(`${BEN}/multiplayer-images/${room.id}/${done.body.id}`)!;
  assert.deepEqual([...stored.bytes], [...PNG]);
  assert.equal(stored.httpMetadata?.contentType, "image/png");
  assert.equal(stored.customMetadata?.account_id, BEN);
  assert.equal(stored.customMetadata?.room_id, room.id);
  assert.equal(bucket.objects.size, 1);
});

test("Uploading is refused to non-members, to a plan without pictures (403 with the reason), to a closed room, and for bad pictures", async () => {
  const { create, join, call, bucket } = await fixture({ noImages: [BEN] });
  const room = (await create()).body.room;
  await join(BEN, "ABCDEF"); await join(CLEO, "ABCDEF");
  assert.equal((await call(DAN, upload(room.id))).status, 404, "Not in the room");
  const locked = await call(BEN, upload(room.id));
  assert.deepEqual([locked.status, locked.body.reason], [403, "images_locked"], "A plan error, never a 401");
  assert.ok(locked.body.error, "With a message");
  assert.equal((await call(CLEO, upload(room.id, { mediaType: "image/svg+xml" }))).body.reason, "invalid_image");
  assert.equal((await call(CLEO, upload(room.id, { data: "not base64!" }))).body.reason, "invalid_image");
  assert.equal((await call(CLEO, upload(room.id, { data: Buffer.from("<script>alert(1)</script>").toString("base64") }))).body.reason, "invalid_image", "The bytes must look like the claimed type");
  assert.equal((await call(CLEO, upload(room.id, { data: Buffer.alloc(1_500_001, 1).toString("base64") }))).status, 413);
  assert.equal((await call(CLEO, { action: "uploadImage", roomId: "x", mediaType: "image/png", data: "AAAA" })).body.reason, "invalid_room_id");
  assert.equal(bucket.objects.size, 0, "Nothing was stored");
  await call(HOST, { action: "close", roomId: room.id });
  const closed = await call(CLEO, upload(room.id));
  assert.deepEqual([closed.status, closed.body.reason], [409, "room_closed"]);
});

test("Uploads have no hidden 100-picture cap; without the bucket or room namespace they fail", async () => {
  const { create, call, bucket } = await fixture();
  const room = (await create()).body.room;
  for (let n = 0; n < 100; n++) bucket.objects.set(`${HOST}/multiplayer-images/${room.id}/x${n}`, { bytes: PNG });
  assert.equal((await call(HOST, upload(room.id))).status, 200);
  for (const options of [{ bucket: false }, { live: false }]) {
    const without = await fixture(options);
    const other = (await without.create()).body.room;
    assert.equal((await without.call(HOST, upload(other.id))).status, 503);
  }
});

test("Reading a picture: current members only, the stored type back, nothing from another room or another account's key", async () => {
  const { create, join, call, raw, bucket } = await fixture();
  const room = (await create()).body.room;
  await join(BEN, "ABCDEF");
  const { id } = (await call(HOST, upload(room.id))).body;
  const read = (user: string, roomId: string, imageId = id, uploaderId = HOST) => raw(user, { action: "image", roomId, imageId, uploaderId });
  const seen = await read(BEN, room.id);
  assert.equal(seen.status, 200);
  assert.equal(seen.headers.get("Content-Type"), "image/png");
  assert.equal(seen.headers.get("Cache-Control"), "private, max-age=3600");
  assert.equal(seen.headers.get("X-Content-Type-Options"), "nosniff");
  assert.deepEqual([...new Uint8Array(await seen.arrayBuffer())], [...PNG]);
  assert.equal((await read(CLEO, room.id)).status, 404, "Not a member");
  // A member of another room cannot read it through their own room, and the key cannot be walked into another prefix.
  const other = (await create(DAN)).body.room;
  assert.equal((await read(DAN, other.id)).status, 404);
  assert.equal((await read(BEN, room.id, "../../x")).status, 400);
  assert.equal((await raw(BEN, { action: "image", roomId: room.id, imageId: id, uploaderId: "../x" })).status, 400);
  // An object whose own record names another room is not served even under this room's key.
  bucket.objects.set(`${HOST}/multiplayer-images/${room.id}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa`, { bytes: PNG, httpMetadata: { contentType: "image/png" }, customMetadata: { room_id: other.id } });
  assert.equal((await read(BEN, room.id, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")).status, 404);
  // Removed from the room: no more reading.
  await call(HOST, { action: "remove", roomId: room.id, userId: BEN });
  assert.equal((await read(BEN, room.id)).status, 404);
});

test("Image permission uses the shared entitlement rule and enables uploads in all-free mode", async () => {
  const { TEAMMATE_IMAGE_MEDIA_TYPES } = await import("../shared/teammateImages.ts");
  const { MULTIPLAYER_IMAGE_MEDIA_TYPES } = await import("../shared/multiplayerProtocol.ts");
  assert.equal(MULTIPLAYER_IMAGE_MEDIA_TYPES, TEAMMATE_IMAGE_MEDIA_TYPES);
  for (const [mode, plan, expected] of [["all_free", "free", true], ["subscriptions", "free", true], ["subscriptions", "pro", true]] as const) {
    const reads: string[] = [];
    const client: any = { from: (table: string) => {
      reads.push(table);
      const builder: any = { select: () => builder, eq: () => builder, not: () => builder, limit: () => builder,
        maybeSingle: async () => ({ data: table === "app_settings" ? { setting_value: { mode } } : table === "usage_entitlements" ? { plan_key: plan } : null, error: null }) };
      return builder;
    } };
    assert.equal(await accountCanUploadImages(client, HOST), expected, `${mode}, ${plan}`);
    if (mode === "all_free") assert.deepEqual(reads, ["app_settings"], "No paid entitlement is needed");
  }
});

test("Upload registration precedes the write, and a failed completion compensates a late R2 write", async () => {
  let complete = false;
  const { create, call, bucket, registrations } = await fixture({ completeUpload: async () => complete });
  const room = (await create()).body.room;
  const put = bucket.put;
  bucket.put = async (...args) => {
    assert.equal(registrations.at(-1)?.phase, "begin", "Persisted before the R2 write");
    return put(...args);
  };
  assert.equal((await call(HOST, upload(room.id))).status, 503);
  assert.equal(bucket.objects.size, 0, "A purge/close during the write leaves no late object");
  assert.deepEqual(registrations.map(item => item.phase), ["begin", "complete"]);
  complete = true;
  assert.equal((await call(HOST, upload(room.id))).status, 200);
  assert.equal(bucket.objects.size, 1);
});

test("A room rejecting registration never writes the image; failed writes are compensated", async () => {
  const refused = await fixture({ beginUpload: async () => false });
  const room = (await refused.create()).body.room;
  assert.equal((await refused.call(HOST, upload(room.id))).status, 409);
  assert.equal(refused.bucket.objects.size, 0);
  const broken = await fixture();
  const other = (await broken.create()).body.room;
  const put = broken.bucket.put;
  broken.bucket.put = async (...args) => { await put(...args); throw new Error("write response lost"); };
  assert.equal((await broken.call(HOST, upload(other.id))).status, 503);
  assert.equal(broken.bucket.objects.size, 0);
});

test("Image size includes the exact 1.5 MB boundary; all supported media types are accepted", async () => {
  const { create, call } = await fixture();
  const room = (await create()).body.room;
  const bytes = Buffer.alloc(1_500_000); PNG.copy(bytes);
  assert.equal((await call(HOST, upload(room.id, { data: bytes.toString("base64") }))).status, 200);
  for (const [mediaType, bytes] of [["image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 0xe0])], ["image/webp", Buffer.from("RIFF0000WEBP")], ["image/gif", Buffer.from("GIF89a")]] as const) {
    assert.equal((await call(HOST, upload(room.id, { mediaType, data: bytes.toString("base64") }))).status, 200);
  }
});

test("Closed rooms remain readable to current members; leaving revokes reads and uploads", async () => {
  const { create, join, call, raw } = await fixture({ noImages: [BEN] });
  const room = (await create()).body.room;
  await join(BEN, "ABCDEF"); await join(CLEO, "ABCDEF");
  const { id } = (await call(HOST, upload(room.id))).body;
  const read = (user: string) => raw(user, { action: "image", roomId: room.id, imageId: id, uploaderId: HOST });
  assert.equal((await read(BEN)).status, 200, "Image permission is not required to read");
  await call(CLEO, { action: "leave", roomId: room.id });
  assert.equal((await read(CLEO)).status, 404);
  assert.equal((await call(CLEO, upload(room.id))).status, 404);
  await call(HOST, { action: "close", roomId: room.id });
  assert.equal((await read(BEN)).status, 200);
});
