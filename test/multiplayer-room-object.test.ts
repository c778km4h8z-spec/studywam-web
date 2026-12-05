import test from "node:test";
import assert from "node:assert/strict";
import { MultiplayerRoom } from "../cloudflare/api/multiplayer/roomObject.ts";
import { handleMultiplayerSocket, roomTicket, roomEvict } from "../cloudflare/api/multiplayer/roomClient.ts";
import worker from "../cloudflare/worker.ts";
import { readFile } from "node:fs/promises";
import { createTestD1 } from "./support-d1.ts";

function state() {
  const data = new Map<string, unknown>();
  let alarm: number | undefined;
  const sockets: any[] = [];
  return {
    sockets, alarm: () => alarm,
    storage: {
      get: async (key: string) => data.get(key), put: async (key: string, value: unknown) => { data.set(key, structuredClone(value)); },
      delete: async (key: string) => data.delete(key), deleteAll: async () => data.clear(), setAlarm: async (at: number) => { alarm = at; },
      list: async ({ prefix, startAfter, limit = Infinity }: any) => new Map([...data.entries()].filter(([key]) => key.startsWith(prefix) && (!startAfter || key > startAfter)).sort().slice(0, limit)),
    },
    acceptWebSocket: (socket: any) => sockets.push(socket), getWebSockets: () => sockets,
  };
}
const post = (room: MultiplayerRoom, path: string, body: unknown) => room.fetch(new Request(`https://room${path}`, { method: "POST", body: JSON.stringify(body) }));
const fakeSocket = (identity: unknown) => { const socket: any = { readyState: 1, sent: [] as unknown[], attachment: identity,
  send: (text: string) => socket.sent.push(JSON.parse(text)), close: (code: number) => { socket.readyState = 3; socket.closedWith = code; },
  serializeAttachment: (value: unknown) => { socket.attachment = value; }, deserializeAttachment: () => socket.attachment }; return socket; };

test("The room object issues tickets to identities the Worker checked, and refuses malformed requests", async () => {
  const room = new MultiplayerRoom(state() as any, {} as any, { touch: async () => {} });
  const ok = await post(room, "/ticket", { roomId: "r1", identity: { userId: "u1", nickname: "Ann", role: "member" }, status: "open" });
  assert.equal(ok.status, 200);
  assert.match((await ok.json()).ticket, /^[A-Za-z0-9]{16,64}$/);
  assert.equal((await post(room, "/ticket", { roomId: "r1", identity: { userId: "u1" }, status: "open" })).status, 400);
  assert.equal((await room.fetch(new Request("https://room/ticket"))).status, 405);
  assert.equal((await post(room, "/nothing", {})).status, 404);
});

test("Connecting needs a WebSocket upgrade and a valid ticket", async () => {
  const room = new MultiplayerRoom(state() as any, {} as any, { touch: async () => {} });
  assert.equal((await room.fetch(new Request("https://room/connect?ticket=abc"))).status, 426);
  const bad = await room.fetch(new Request("https://room/connect?ticket=0123456789abcdef0123", { headers: { Upgrade: "websocket" } }));
  assert.equal(bad.status, 401);
});

test("Messages on a connected socket reach everyone; evicting and closing go through the object", async () => {
  const s = state();
  const room = new MultiplayerRoom(s as any, {} as any, { touch: async () => {} });
  await post(room, "/ticket", { roomId: "r1", identity: { userId: "host", nickname: "Host", role: "host" }, status: "open" });
  const host = fakeSocket({ userId: "host", nickname: "Host", role: "host" }), ben = fakeSocket({ userId: "ben", nickname: "Ben", role: "member" });
  s.sockets.push(host, ben);
  await room.webSocketMessage(ben, JSON.stringify({ type: "say", clientId: "client-0000001", text: "hello" }));
  assert.equal(host.sent.at(-1).message.text, "hello");
  await post(room, "/evict", { userIds: ["ben"] });
  assert.equal(ben.closedWith, 4003);
  await room.webSocketClose(ben, 4003);
  assert.deepEqual(host.sent.at(-1), { type: "presence", online: ["host"] }, "A closed socket is not online");
  await post(room, "/close", {});
  assert.deepEqual(host.sent.at(-1), { type: "closed" });
  await room.webSocketMessage(host, JSON.stringify({ type: "say", clientId: "client-0000002", text: "late" }));
  assert.equal(host.sent.at(-1).reason, "room_closed");
  assert.ok(s.alarm(), "Self-expiry set");
  await room.alarm();
  assert.equal(host.closedWith, undefined, "Not yet expired: an alarm may also be AI work");
  await s.storage.put("meta", { ...(await s.storage.get("meta") as object), expiresAt: 1 });
  await room.alarm();
  assert.equal(host.closedWith, 4004, "Past its self-expiry: everything goes");
});

test("The room object writes history only with the enabled switch and D1 binding", async () => {
  const d1 = createTestD1();
  d1.sqlite.exec(await readFile(new URL("../d1/0010_conversation_text_index.sql", import.meta.url), "utf8"));
  d1.sqlite.exec(await readFile(new URL("../d1/0011_conversation_text_index_folded.sql", import.meta.url), "utf8"));
  const cast = { title: "Algebra room", members: [{ userId: "host" }, { userId: "ben" }] };
  const send = async (env: any, id: string) => {
    const s = state(), room = new MultiplayerRoom(s as any, env, { touch: async () => {} });
    await post(room, "/ticket", { roomId: id, identity: { userId: "host", nickname: "Host", role: "host" }, status: "open" });
    await s.storage.put("cast", cast);
    const socket = fakeSocket({ userId: "host", nickname: "Host", role: "host" });
    s.sockets.push(socket);
    await room.webSocketMessage(socket, JSON.stringify({ type: "say", clientId: "client-history01", text: "x plus two" }));
    return socket;
  };
  await send({ HISTORY_SEARCH_ENABLED: "true" }, "no-db");
  await send({ HISTORY_SEARCH_ENABLED: "false", STUDY_DB: d1 }, "off");
  assert.equal(d1.sqlite.prepare("select count(*) n from conversation_text_index").get()!.n, 0);
  const socket = await send({ HISTORY_SEARCH_ENABLED: "true", STUDY_DB: d1 }, "on");
  assert.equal(socket.sent.at(-1).type, "message");
  assert.deepEqual(d1.sqlite.prepare("select user_id, conversation_id, kind, title from conversation_text_index order by user_id").all().map(row => ({ ...row })), [
    { user_id: "ben", conversation_id: "room:on", kind: "room", title: "Algebra room" },
    { user_id: "host", conversation_id: "room:on", kind: "room", title: "Algebra room" },
  ]);
  const broken = await send({ HISTORY_SEARCH_ENABLED: "true", STUDY_DB: createTestD1() }, "broken");
  assert.equal(broken.sent.at(-1).type, "message", "missing index table does not block the message");
});

test("The socket entry checks the request before handing it to the room's object", async () => {
  const seen: string[] = [];
  const env: any = { MULTIPLAYER_ROOMS: { idFromName: (name: string) => `id:${name}`, get: (id: string) => ({ fetch: async (request: Request) => { seen.push(`${id} ${new URL(request.url).pathname}${new URL(request.url).search} ${request.headers.get("Upgrade")}`); return new Response("ok"); } }) } };
  const room = "11111111-1111-4111-8111-111111111111", ticket = "0123456789abcdef0123";
  const url = (query: string) => `https://studywam.test/api/multiplayer-socket?${query}`;
  assert.equal((await handleMultiplayerSocket(new Request(url(`room=${room}&ticket=${ticket}`)), env)).status, 426, "No upgrade");
  assert.equal((await handleMultiplayerSocket(new Request(url(`room=bad&ticket=${ticket}`), { headers: { Upgrade: "websocket" } }), env)).status, 401);
  assert.equal((await handleMultiplayerSocket(new Request(url(`room=${room}&ticket=x`), { headers: { Upgrade: "websocket" } }), env)).status, 401);
  assert.equal((await handleMultiplayerSocket(new Request(url(`room=${room}&ticket=${ticket}`), { headers: { Upgrade: "websocket" } }), {} as any)).status, 401, "No binding");
  await worker.fetch(new Request(url(`room=${room}&ticket=${ticket}`), { headers: { Upgrade: "websocket" } }), env);
  assert.deepEqual(seen, [`id:${room} /connect?ticket=${ticket} websocket`], "Routed before the API router, to the room's own object");
  await roomTicket({ MULTIPLAYER_ROOMS: { idFromName: (n: string) => n, get: () => ({ fetch: async () => new Response(JSON.stringify({ ticket: "t".repeat(20) })) }) } } as any, room, { userId: "u", nickname: "n", role: "member" }, "open");
  await roomEvict({ MULTIPLAYER_ROOMS: { idFromName: (n: string) => n, get: () => ({ fetch: async () => { throw new Error("down"); } }) } } as any, room, ["u"]);
});

const { bucketRoomImages, deleteKeys, looksLike, roomImageKey, roomImagePrefix } = await import("../cloudflare/api/multiplayer/roomImages.ts");

test("Picture keys sit under the uploader's own prefix, so deleting the account's prefix takes them", () => {
  assert.equal(roomImageKey("user-1", "room-1", "pic-1"), "user-1/multiplayer-images/room-1/pic-1");
  assert.ok(roomImageKey("user-1", "room-1", "pic-1").startsWith("user-1/"));
  assert.ok(roomImageKey("user-1", "room-1", "pic-1").startsWith(roomImagePrefix("user-1", "room-1")));
});

test("Deleting keys goes in batches of at most 1000", async () => {
  const batches: number[] = [];
  await deleteKeys({ delete: async keys => { batches.push([keys].flat().length); } }, Array.from({ length: 2500 }, (_, n) => `k${n}`));
  assert.deepEqual(batches, [1000, 1000, 500]);
  await deleteKeys({ delete: async () => { throw new Error("nothing to delete"); } }, []);
});

test("The bucket port: head and read only for the allowed picture types, read gives base64, remove batches", async () => {
  const objects = new Map<string, { type: string | undefined; bytes: number[] }>([["a", { type: "image/png", bytes: [1, 2, 3] }], ["b", { type: "text/html", bytes: [1] }], ["c", { type: undefined, bytes: [1] }]]);
  const deleted: string[][] = [];
  const bucket: any = { head: async (key: string) => objects.has(key) ? { httpMetadata: { contentType: objects.get(key)!.type } } : null,
    get: async (key: string) => objects.has(key) ? { body: new Response(new Uint8Array(objects.get(key)!.bytes)).body, httpMetadata: { contentType: objects.get(key)!.type } } : null,
    list: async ({ prefix }: { prefix: string }) => ({ objects: [...objects.keys()].filter(key => key.startsWith(prefix)).map(key => ({ key })) }),
    delete: async (keys: string[]) => { deleted.push(keys); } };
  const ports = bucketRoomImages(bucket);
  assert.deepEqual(await ports.head("a"), { mediaType: "image/png" });
  assert.equal(await ports.head("b"), null, "Not a picture type");
  assert.equal(await ports.head("c"), null);
  assert.equal(await ports.head("missing"), null);
  assert.deepEqual(await ports.read("a"), { mediaType: "image/png", base64: "AQID" });
  assert.equal(await ports.read("b"), null);
  assert.deepEqual(await ports.list("a"), ["a"]);
  await ports.remove(Array.from({ length: 1001 }, (_, n) => `k${n}`));
  assert.deepEqual(deleted.map(keys => keys.length), [1000, 1]);
});

test("looksLike: the first bytes must match the claimed picture type", () => {
  const bytes = (...values: number[]) => new Uint8Array(values);
  const text = (value: string) => bytes(...[...value].map(character => character.charCodeAt(0)));
  assert.equal(looksLike("image/jpeg", bytes(0xff, 0xd8, 0xff, 0xe0)), true);
  assert.equal(looksLike("image/png", bytes(0x89, 0x50, 0x4e, 0x47, 0x0d)), true);
  assert.equal(looksLike("image/gif", text("GIF89a")), true);
  assert.equal(looksLike("image/webp", text("RIFF\0\0\0\0WEBPVP8 ")), true);
  assert.equal(looksLike("image/png", bytes(0xff, 0xd8, 0xff)), false);
  assert.equal(looksLike("image/jpeg", text("<script>alert(1)</script>")), false);
  assert.equal(looksLike("image/svg+xml", text("<svg")), false);
});

test("The room object takes its picture port from the conversations bucket binding, and none without it", async () => {
  const object = (env: any) => new MultiplayerRoom(state() as any, env, { touch: async () => {} });
  const frame = async (room: MultiplayerRoom) => {
    const s = (room as any).state;
    s.sockets.push(fakeSocket({ userId: "host", nickname: "Host", role: "host" }));
    await post(room, "/ticket", { roomId: "r1", identity: { userId: "host", nickname: "Host", role: "host" }, status: "open" });
    await room.webSocketMessage(s.sockets[0], JSON.stringify({ type: "say", clientId: "client-0000009", text: "pic", images: ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"] }));
    return s.sockets[0].sent.at(-1);
  };
  assert.equal((await frame(object({}))).reason, "invalid_frame", "No binding: no pictures");
  const bound = await frame(object({ R2_CONVERSATIONS: { head: async () => ({ httpMetadata: { contentType: "image/jpeg" } }) } }));
  assert.equal(bound.message.images[0].uploaderId, "host");
});

test("R2 listing follows every cursor before deleting more than 1000 orphan uploads", async () => {
  const requested: (string | undefined)[] = [], deleted: string[][] = [];
  const all = Array.from({ length: 2501 }, (_, index) => `host/multiplayer-images/r1/${index}`);
  const ports = bucketRoomImages({
    list: async ({ cursor, limit }: any) => {
      requested.push(cursor); assert.equal(limit, 1000);
      const start = Number(cursor || 0), end = Math.min(start + 1000, all.length);
      return { objects: all.slice(start, end).map(key => ({ key })), truncated: end < all.length, cursor: String(end) };
    }, delete: async (keys: string[]) => { deleted.push(keys); },
  } as any);
  const keys = await ports.list("host/multiplayer-images/r1/");
  assert.deepEqual(requested, [undefined, "1000", "2000"]);
  await ports.remove(keys);
  assert.deepEqual(deleted.map(batch => batch.length), [1000, 1000, 501]);
});

test("The namespace upload registration validates IDs and rejects completion after purge", async () => {
  const room = new MultiplayerRoom(state() as any, {} as any, { touch: async () => {} });
  const data = { roomId: "r1", userId: "u1", imageId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", phase: "begin" };
  assert.equal((await post(room, "/image-upload", { ...data, imageId: "../bad" })).status, 400);
  assert.equal((await post(room, "/image-upload", { ...data, phase: "other" })).status, 400);
  assert.deepEqual(await (await post(room, "/image-upload", data)).json(), { ok: true });
  await post(room, "/purge", {});
  assert.deepEqual(await (await post(room, "/image-upload", { ...data, phase: "complete" })).json(), { ok: false });
  assert.deepEqual(await (await post(room, "/image-upload", data)).json(), { ok: false });
  assert.equal((await post(room, "/ticket", { roomId: "r1", identity: { userId: "u1", nickname: "Ann", role: "member" }, status: "open" })).status, 410);
});


test("Cap updates through hibernating socket wrappers persist, broadcast and reject closed or removed connections", async () => {
  const s = state(), room = new MultiplayerRoom(s as any, {} as any, { touch: async () => {} });
  const host = fakeSocket({ userId: "host", nickname: "Host", role: "host" }), ben = fakeSocket({ userId: "ben", nickname: "Ben", role: "member" });
  const teacher = { id: "teacher", role: "teacher", name: "Teacher", personality: "", speakingStyle: "", teachingStyle: "" };
  await post(room, "/ticket", { roomId: "r1", identity: host.attachment, status: "open", cast: { title: "Room", hostId: "host", teacher,
    members: [{ ...host.attachment, teammates: [] }, { ...ben.attachment, teammates: [] }] } });
  s.sockets.push(host, ben);
  await room.webSocketMessage(ben, JSON.stringify({ type: "cap", perHour: null }));
  assert.equal(await s.storage.get("cap:ben"), null);
  assert.deepEqual(host.sent.at(-1), { type: "cap", ownerId: "ben", perHour: null });
  assert.deepEqual(ben.sent.at(-1), host.sent.at(-1));
  ben.readyState = 3;
  await room.webSocketMessage(ben, JSON.stringify({ type: "cap", perHour: 200 }));
  assert.equal(await s.storage.get("cap:ben"), null);
  ben.readyState = 1;
  await post(room, "/evict", { userIds: ["ben"] });
  await room.webSocketMessage(ben, JSON.stringify({ type: "cap", perHour: 200 }));
  assert.equal(await s.storage.get("cap:ben"), null);
});
