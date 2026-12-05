import test from "node:test";
import assert from "node:assert/strict";
const memory = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => { memory.set(key, String(value)); }, removeItem: (key: string) => { memory.delete(key); } } });
const { applyFrame, initialRoomState, dismissNotice } = await import("../src/multiplayer/roomState.ts");
const { RoomConnection, RECONNECT_DELAYS_MS, socketUrl, subscribeRoomWake } = await import("../src/multiplayer/roomConnection.ts");
const { mergeRoomMemory } = await import("../src/multiplayer/roomMemory.ts");
const { createRoom, joinRoom, reportMember, roomTicket, MultiplayerError } = await import("../src/multiplayer/multiplayerApi.ts");
const { hiddenMembers, setHidden } = await import("../src/multiplayer/hiddenMembers.ts");
import type { RoomMessage } from "../shared/multiplayerProtocol.ts";
import type { RoomLiveState } from "../src/multiplayer/roomState.ts";

const human = (seq: number, clientId = `client-${seq}aaaa`): RoomMessage => ({ seq, id: `msg-${seq}`, at: "2026-10-18T08:00:00.000Z", kind: "human", userId: "u1", nickname: "Ann", text: `m${seq}`, clientId });
const ai = (seq: number, speaker = "mate-00000001"): RoomMessage => ({ seq, id: `msg-${seq}`, at: "2026-10-18T08:00:00.000Z", kind: "ai", speaker, name: "Annie", ownerId: "u1", ownerNickname: "Ann", text: "hi" });

test("Room state: messages in order and once, sends confirmed by the room, thinking cleared by the AI's message", () => {
  let state = initialRoomState();
  state = applyFrame(state, { type: "welcome", userId: "u1", status: "open", latest: 3, online: ["u1"] });
  assert.equal(state.status, "open");
  state = { ...state, sending: { "client-3aaaa": "m3" } };
  state = applyFrame(state, { type: "messages", messages: [human(2), human(1)], more: true });
  state = applyFrame(state, { type: "messages", messages: [human(2), human(3)], more: false });
  assert.deepEqual(state.messages.map(message => message.seq), [1, 2, 3]);
  assert.equal(state.latest, 3);
  assert.deepEqual(state.sending, {}, "The room confirmed it");
  state = applyFrame(state, { type: "ai", speaker: "mate-00000001", ownerId: "u1" });
  assert.deepEqual(state.thinking, { speaker: "mate-00000001", ownerId: "u1" });
  state = applyFrame(state, { type: "message", message: ai(4) });
  assert.equal(state.thinking, null);
  state = applyFrame(state, { type: "closed" });
  assert.equal(state.status, "closed");
});

test("Room state: errors drop the failed send and show a notice; memory is kept once; notices stay few", () => {
  let state: RoomLiveState = { ...initialRoomState(), sending: { "client-xxxxxxxx": "hello" } };
  state = applyFrame(state, { type: "error", reason: "rate_limited", clientId: "client-xxxxxxxx" });
  assert.deepEqual(state.sending, {});
  assert.equal(state.notices[0].reason, "rate_limited");
  state = dismissNotice(state, state.notices[0].key);
  assert.equal(state.notices.length, 0);
  for (let n = 0; n < 8; n++) state = applyFrame(state, { type: "notice", reason: "ai_quota", speaker: "mate-00000001" });
  assert.equal(state.notices.length, 5);
  const item = { seq: 4, speaker: "mate-00000001", state: "{}", at: "x" };
  state = applyFrame(applyFrame(state, { type: "memory", items: [item] }), { type: "memory", items: [item] });
  assert.equal(state.memory.length, 1);
});

/** A socket and timers under the test's control. */
function harness(ticket: () => Promise<{ socket: string }>) {
  const cleared: unknown[] = [];
  let wake!: () => void, unsubscriptions = 0;
  const sockets: any[] = [], timers: { fn: () => void; ms: number }[] = [], statuses: string[] = [], frames: unknown[] = [];
  const connection = new RoomConnection({ ticket, subscribeWake: callback => { wake = callback; return () => { unsubscriptions++; }; }, latest: () => 7, onFrame: frame => frames.push(frame), onStatus: status => statuses.push(status),
    openSocket: url => { const socket: any = { url, readyState: 0, sent: [] as string[], send: (data: string) => socket.sent.push(JSON.parse(data)), close: () => { socket.readyState = 3; },
      onopen: null, onmessage: null, onclose: null, onerror: null }; sockets.push(socket); return socket; },
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: timer => { cleared.push(timer); } });
  const open = (socket: any) => { socket.readyState = 1; socket.onopen(); };
  return { connection, sockets, timers, cleared, statuses, frames, open, wake: () => wake(), unsubscriptions: () => unsubscriptions };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

test("The connection asks for what it missed, passes frames on, and reconnects with a fresh ticket after a drop", async () => {
  let tickets = 0;
  Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { protocol: "https:", host: "studywam.test" } } });
  const h = harness(async () => ({ socket: `/api/multiplayer-socket?room=r&ticket=t${++tickets}` }));
  await h.connection.start();
  assert.equal(h.sockets[0].url, "wss://studywam.test/api/multiplayer-socket?room=r&ticket=t1");
  h.open(h.sockets[0]);
  assert.deepEqual(h.sockets[0].sent[0], { type: "hello", after: 7 });
  h.sockets[0].onmessage({ data: JSON.stringify({ type: "presence", online: ["u1"] }) });
  h.sockets[0].onmessage({ data: "garbage" });
  assert.deepEqual(h.frames, [{ type: "presence", online: ["u1"] }]);
  h.sockets[0].readyState = 3;
  h.sockets[0].onclose({ code: 1006 });
  assert.equal(h.statuses.at(-1), "reconnecting");
  const retry = h.timers.find(timer => timer.ms === RECONNECT_DELAYS_MS[0])!;
  assert.ok(retry, "Waits a moment first");
  retry.fn(); await settle();
  assert.equal(h.sockets[1].url.endsWith("ticket=t2"), true, "A new one-time ticket");
  assert.equal(h.connection.send({ type: "ping" }), false, "Not open yet: the caller keeps the message");
  h.open(h.sockets[1]);
  assert.equal(h.connection.send({ type: "ping" }), true);
  assert.equal(h.statuses.at(-1), "open");
  h.sockets[0].onmessage({ data: JSON.stringify({ type: "cap", ownerId: "u1", perHour: 1 }) });
  const timerCount = h.timers.length;
  h.sockets[0].onopen();
  const clearCount = h.cleared.length;
  h.sockets[0].onclose({ code: 1006 });
  assert.equal(h.cleared.length, clearCount, "A stale close cannot clear the new keepalive");
  assert.deepEqual(h.frames, [{ type: "presence", online: ["u1"] }], "A replaced socket cannot acknowledge a new save");
  assert.equal(h.timers.length, timerCount, "A stale open event creates no keepalive timer");
  h.connection.stop();
  h.sockets[1].onmessage({ data: JSON.stringify({ type: "cap", ownerId: "u1", perHour: 1 }) });
  assert.equal(h.frames.length, 1, "Stopped sockets cannot change confirmed state");
});

test("Removed from the room, or the room gone: no reconnecting", async () => {
  const removed = harness(async () => ({ socket: "/s" }));
  await removed.connection.start();
  removed.open(removed.sockets[0]);
  removed.sockets[0].onclose({ code: 4003 });
  assert.equal(removed.statuses.at(-1), "removed");
  assert.equal(removed.timers.filter(timer => RECONNECT_DELAYS_MS.includes(timer.ms)).length, 0);
  const gone = harness(async () => { throw Object.assign(new Error("x"), { status: 404 }); });
  await gone.connection.start();
  assert.equal(gone.statuses.at(-1), "removed");
  const stopped = harness(async () => ({ socket: "/s" }));
  await stopped.connection.start();
  stopped.connection.stop();
  stopped.sockets[0].onclose({ code: 1006 });
  assert.equal(stopped.timers.filter(timer => RECONNECT_DELAYS_MS.includes(timer.ms)).length, 0, "Stopped on purpose");
  assert.equal(socketUrl("/x", { protocol: "http:", host: "localhost:5173" }), "ws://localhost:5173/x");
});

test("waking a silently OPEN socket requests a fresh ticket and backfills after the last sequence", async () => {
  let tickets = 0;
  const h = harness(async () => ({ socket: `/s?ticket=${++tickets}` }));
  await h.connection.start(); const old = h.sockets[0]; h.open(old);
  const oldPing = h.timers.at(-1)!;
  h.wake(); await settle();
  assert.equal(old.readyState, 3); assert.equal(tickets, 2);
  h.open(h.sockets[1]); assert.deepEqual(h.sockets[1].sent[0], { type: "hello", after: 7 });
  const timers = h.timers.length;
  oldPing.fn(); old.onclose({ code: 1006 }); old.onopen();
  old.onmessage({ data: JSON.stringify({ type: "message", message: ai(8) }) });
  assert.equal(h.timers.length, timers); assert.equal(h.frames.length, 0);
  h.sockets[1].onmessage({ data: JSON.stringify({ type: "messages", messages: [ai(8)], more: false }) });
  assert.equal(h.frames.length, 1);
  h.connection.stop(); h.connection.stop(); h.wake(); await settle();
  assert.equal(tickets, 2); assert.equal(h.unsubscriptions(), 1);
});

test("wake generations fence late tickets and late permission errors; stopping fences all pending results", async () => {
  const tickets: { resolve: (value: { socket: string }) => void; reject: (error: unknown) => void }[] = [];
  const h = harness(() => new Promise((resolve, reject) => { tickets.push({ resolve, reject }); }));
  const starting = h.connection.start(); h.wake();
  tickets[1].resolve({ socket: "/fresh" }); await settle();
  assert.equal(h.sockets.length, 1); assert.ok(h.sockets[0].url.endsWith("/fresh"));
  tickets[0].reject(Object.assign(new Error("stale refusal"), { status: 403 })); await starting;
  assert.ok(!h.statuses.includes("removed"));
  h.wake(); h.wake();
  tickets[2].resolve({ socket: "/old" }); await settle(); assert.equal(h.sockets.length, 1);
  h.connection.stop(); tickets[3].resolve({ socket: "/after-stop" }); await settle();
  assert.equal(h.sockets.length, 1); assert.equal(h.unsubscriptions(), 1);
});

test("wake cannot revive removed rooms or removed memberships and releases its subscription", async () => {
  let tickets = 0;
  const h = harness(async () => { tickets++; return { socket: "/s" }; });
  await h.connection.start(); h.open(h.sockets[0]); h.sockets[0].onclose({ code: 4004 });
  h.wake(); await settle(); assert.equal(tickets, 1); assert.equal(h.unsubscriptions(), 1);
  const denied = harness(async () => { throw Object.assign(new Error("removed"), { status: 403 }); });
  await denied.connection.start(); denied.wake(); await settle();
  assert.equal(denied.statuses.at(-1), "removed"); assert.equal(denied.unsubscriptions(), 1);
});

test("default wake subscription only reacts to visible pages and BFCache restoration, and cleans up", () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const win = new EventTarget(), doc = Object.assign(new EventTarget(), { visibilityState: "hidden" });
  Object.defineProperty(globalThis, "window", { configurable: true, value: win });
  Object.defineProperty(globalThis, "document", { configurable: true, value: doc });
  let wakes = 0;
  try {
    const unsubscribe = subscribeRoomWake(() => { wakes++; });
    doc.dispatchEvent(new Event("visibilitychange")); assert.equal(wakes, 0);
    doc.visibilityState = "visible"; doc.dispatchEvent(new Event("visibilitychange")); assert.equal(wakes, 1);
    win.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: false })); assert.equal(wakes, 1);
    win.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })); assert.equal(wakes, 2);
    unsubscribe(); doc.dispatchEvent(new Event("visibilitychange"));
    win.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })); assert.equal(wakes, 2);
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow); else Reflect.deleteProperty(globalThis, "window");
    if (previousDocument) Object.defineProperty(globalThis, "document", previousDocument); else Reflect.deleteProperty(globalThis, "document");
  }
});

test("Room memory goes into the roster: only what to remember, marked, once, for the learner's own teammates", () => {
  const roster: any = { version: 1, members: [{ id: "mate-00000001", role: "classmate", name: "Annie", personality: "", speakingStyle: "", baseline: "", strengths: "", weaknesses: "",
    learningPace: "", state: { level: "keeps up", learner: "careful", memory: ["old"] } }] };
  const items = [{ seq: 4, speaker: "mate-00000001", state: JSON.stringify({ level: "lost", learner: "sloppy", remember: ["Ben explained halves"] }), at: "x" },
    { seq: 5, speaker: "mate-00000009", state: JSON.stringify({ remember: ["not mine"] }), at: "x" }];
  const first = mergeRoomMemory(roster, "room-1", items, [], "from a room");
  assert.deepEqual(first.roster.members[0].state, { level: "keeps up", learner: "careful", memory: ["old", "[from a room] Ben explained halves"] }, "Level and reading unchanged");
  assert.deepEqual(first.done, ["room-1:4", "room-1:5"]);
  const again = mergeRoomMemory(first.roster, "room-1", items, first.done, "from a room");
  assert.deepEqual(again.roster.members[0].state!.memory, first.roster.members[0].state!.memory, "Once");
});

test("The API sends what the server expects and turns refusals into errors with the server's words", async () => {
  const sent: { url: string; body: any }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, body: init.body ? JSON.parse(String(init.body)) : null });
    if (sent.length === 3) return new Response(JSON.stringify({ reason: "room_full", error: "This room is full" }), { status: 409 });
    return new Response(JSON.stringify({ room: { id: "r1" }, ticket: "t", socket: "/s", ok: true }), { status: 200 });
  }) as typeof fetch;
  const auth = { accessToken: "token" };
  const teacher = { id: "teacher" as const, role: "teacher" as const, name: "Ms Li", personality: "", speakingStyle: "", teachingStyle: "" };
  await createRoom(auth, { title: "T", nickname: "Ann", teacher, teammates: [] });
  await roomTicket(auth, "r1");
  await assert.rejects(joinRoom(auth, { code: "ABCDEF", nickname: "Ann", teammates: [] }), (error: unknown) => error instanceof MultiplayerError && error.status === 409 && error.message === "This room is full");
  await reportMember(auth, { roomId: "r1", reason: "spam" });
  assert.deepEqual(sent.map(item => item.body.action), ["create", "ticket", "join", "report"]);
  assert.equal(sent[0].url, "/api/multiplayer-rooms");
});

test("Blocked members are hidden on this device, per account", () => {
  assert.deepEqual(setHidden("owner-1", "u2", true), ["u2"]);
  assert.deepEqual(hiddenMembers("owner-2"), []);
  assert.deepEqual(setHidden("owner-1", "u2", false), []);
});

const { roomMentionChoices, unreadMentionSeqs, lastRead, markRead, mentionsMember } = await import("../src/multiplayer/roomMentions.ts");
const roomLike = { teacher: { id: "teacher" as const, role: "teacher" as const, name: "Ms Li", personality: "", speakingStyle: "", teachingStyle: "" },
  members: [{ userId: "u1", nickname: "Ann", role: "host" as const, teammates: [{ id: "mate-00000001", name: "Annie", gender: "female" as const }] },
    { userId: "u2", nickname: "Ben", role: "member" as const, teammates: [{ id: "mate-00000002", name: "Bob", gender: "male" as const }] }] };

test("@ choices: the teacher, then everyone's teammates, then the other people (not me)", () => {
  const choices = roomMentionChoices(roomLike as never, "u1");
  assert.deepEqual(choices.map(choice => [choice.kind, choice.name]), [["teacher", "Ms Li"], ["teammate", "Annie"], ["teammate", "Bob"], ["member", "Ben"]]);
  assert.equal(choices[2].owner, "Ben");
});

test("Unread @ mentions count from the last read number, and only other people's messages", () => {
  const said = (seq: number, userId: string, text: string): RoomMessage => {
    const message = human(seq);
    return message.kind === "human" ? { ...message, userId, text } : message;
  };
  const messages = [said(1, "u2", "@Ann 看这题"), said(2, "u2", "没人@你"), said(3, "u1", "@Ann 自己"), said(4, "u2", "@ann 再看")];
  const members = roomLike.members;
  assert.deepEqual(unreadMentionSeqs(messages, "u1", members, 0), [1, 4]);
  assert.deepEqual(unreadMentionSeqs(messages, "u1", members, 1), [4]);
  assert.deepEqual(unreadMentionSeqs(messages, "u1", members, 4), []);
  assert.equal(mentionsMember("@Ann", members[0]), true);
});

test("The read mark is kept per account and room, and only moves forward", () => {
  memory.clear();
  assert.equal(lastRead("u1", "r1"), 0);
  assert.equal(markRead("u1", "r1", 5), 5);
  assert.equal(markRead("u1", "r1", 3), 5);
  assert.equal(lastRead("u1", "r1"), 5);
  assert.equal(lastRead("u1", "r2"), 0);
  assert.equal(lastRead("u2", "r1"), 0);
});

test("Quiet lists: the welcome and quiet frames set them per owner, an empty list clears, toggles keep the host's teacher", async () => {
  const { isQuiet, toggleQuiet, allQuiet, setAllQuiet } = await import("../src/multiplayer/roomQuiet.ts");
  let state = applyFrame(initialRoomState(), { type: "welcome", userId: "u1", status: "open", latest: 0, online: [], quiet: { u2: ["mate-00000002"] } });
  assert.deepEqual(state.quiet, { u2: ["mate-00000002"] });
  state = applyFrame(state, { type: "quiet", ownerId: "u1", speakers: ["teacher"] });
  assert.deepEqual(state.quiet, { u2: ["mate-00000002"], u1: ["teacher"] });
  state = applyFrame(state, { type: "quiet", ownerId: "u2", speakers: [] });
  assert.deepEqual(state.quiet, { u1: ["teacher"] });
  state = applyFrame(state, { type: "welcome", userId: "u1", status: "open", latest: 0, online: [] });
  assert.deepEqual(state.quiet, {}, "A fresh welcome replaces the lists");
  assert.deepEqual(toggleQuiet(["teacher"], "mate-00000001"), ["teacher", "mate-00000001"]);
  assert.deepEqual(toggleQuiet(["teacher", "mate-00000001"], "mate-00000001"), ["teacher"]);
  assert.equal(isQuiet(["teacher"], "teacher"), true);
  const mates = ["mate-00000001", "mate-00000002"];
  assert.equal(allQuiet(["mate-00000001"], mates), false);
  assert.equal(allQuiet([], []), false, "No teammates: nothing to silence");
  assert.deepEqual(setAllQuiet(["teacher", "mate-00000001"], mates, true), ["teacher", "mate-00000001", "mate-00000002"]);
  assert.deepEqual(setAllQuiet(["teacher", "mate-00000001"], mates, false), ["teacher"], "The teacher switch stays");
});

const invite = await import("../src/multiplayer/roomInvite.ts");

test("Invite: copy is the bare code, the link is always https on the production domain", () => {
  assert.equal(invite.inviteCopyText("58m2wm"), "58M2WM");
  assert.equal(invite.inviteCopyText("58M-2WM"), "58M2WM");
  assert.ok(invite.INVITE_LINK_BASE.startsWith("https://"));
  assert.equal(invite.inviteLink("58m2wm"), "https://studywam.com/teammates?join=58M2WM");
  assert.equal(invite.inviteShareFallbackText("Join me", "58M2WM"), "Join me\nhttps://studywam.com/teammates?join=58M2WM");
});

test("Invite share: the system sheet when there is one, else clipboard with the link, and cancelling is not a failure", async () => {
  const input = { code: "58M2WM", title: "T", message: "Join me" };
  const shared: unknown[] = [], copied: string[] = [];
  const clipboard = { writeText: async (text: string) => { copied.push(text); } };
  assert.equal(await invite.shareInvite({ share: async data => { shared.push(data); }, clipboard }, input), "shared");
  assert.deepEqual(shared, [{ title: "T", text: "Join me", url: "https://studywam.com/teammates?join=58M2WM" }]);
  assert.deepEqual(copied, []);
  assert.equal(await invite.shareInvite({ clipboard }, input), "copied");
  assert.deepEqual(copied, ["Join me\nhttps://studywam.com/teammates?join=58M2WM"]);
  const abort = Object.assign(new Error("x"), { name: "AbortError" });
  assert.equal(await invite.shareInvite({ share: async () => { throw abort; }, clipboard }, input), "cancelled");
  assert.equal(await invite.shareInvite({ share: async () => { throw new Error("no"); }, clipboard }, input), "copied");
  assert.equal(await invite.shareInvite({}, input), "failed");
  assert.equal(await invite.shareInvite({ clipboard: { writeText: async () => { throw new Error("denied"); } } }, input), "failed");
});

const { RoomImageCache, sendRoomMessage } = await import("../src/multiplayer/roomImages.ts");
const { uploadImage, fetchImage } = await import("../src/multiplayer/multiplayerApi.ts");
const ref = (imageId: string) => ({ roomId: "r1", uploaderId: "u1", imageId });
const picture = (name: string) => ({ dataUrl: `data:image/jpeg;base64,${name}`, base64: name, mediaType: "image/jpeg", blob: new Blob([name]) });

test("The picture cache: one fetch per picture, URLs revoked on release, a failed fetch tried again", async () => {
  const loads: string[] = [], made: string[] = [], revoked: string[] = [];
  let failing = true;
  const cache = new RoomImageCache(async item => { loads.push(item.imageId); if (item.imageId === "bad" && failing) throw new Error("down"); return new Blob([item.imageId]); },
    { create: () => { const url = `blob:${made.length}`; made.push(url); return url; }, revoke: url => { revoked.push(url); } });
  const [a, again] = await Promise.all([cache.get(ref("a")), cache.get(ref("a"))]);
  assert.equal(a, again);
  assert.equal(await cache.get(ref("a")), a);
  assert.deepEqual(loads, ["a"], "Fetched once");
  await assert.rejects(cache.get(ref("bad")));
  failing = false;
  assert.equal(await cache.get(ref("bad")), "blob:1", "Not remembered as failed");
  cache.release();
  assert.deepEqual(revoked.sort(), ["blob:0", "blob:1"]);
  assert.notEqual(await cache.get(ref("a")), a, "A released cache loads again");
});

test("A picture that finishes loading after the cache was released is not kept", async () => {
  const revoked: string[] = [];
  let finish!: (blob: Blob) => void;
  const cache = new RoomImageCache(() => new Promise<Blob>(resolve => { finish = resolve; }), { create: () => "blob:late", revoke: url => { revoked.push(url); } });
  const pending = cache.get(ref("a"));
  cache.release();
  finish(new Blob(["x"]));
  await pending;
  assert.deepEqual(revoked, ["blob:late"]);
});

test("Sending with pictures: uploads one after another, then the message with their ids", async () => {
  const log: string[] = [];
  const [one, two] = [picture("one"), picture("two")];
  const outcome = await sendRoomMessage({ text: "see", images: [one, two], uploaded: new Map(),
    upload: async image => { log.push(`upload ${image.base64} start`); await new Promise(resolve => setTimeout(resolve, image === one ? 10 : 0)); log.push(`upload ${image.base64} done`); return `id-${image.base64}`; },
    say: (text, ids) => { log.push(`say ${text} ${ids.join(",")}`); } });
  assert.deepEqual(outcome, { ok: true });
  assert.deepEqual(log, ["upload one start", "upload one done", "upload two start", "upload two done", "say see id-one,id-two"]);
});

test("A failed upload says nothing and keeps what already went up, so a retry uploads only the rest", async () => {
  const [one, two] = [picture("one"), picture("two")];
  const uploaded = new Map<typeof one, string>(), said: unknown[] = [], uploads: string[] = [];
  let down = true;
  const input = { text: "", images: [one, two], uploaded,
    upload: async (image: typeof one) => { uploads.push(image.base64); if (image === two && down) throw new MultiplayerError(503, "r2_write_failed", "x"); return `id-${image.base64}`; },
    say: (text: string, ids: string[]) => { said.push([text, ids]); } };
  assert.deepEqual(await sendRoomMessage(input), { ok: false, reason: "upload_failed" });
  assert.deepEqual(said, [], "No message went out");
  down = false;
  assert.deepEqual(await sendRoomMessage(input), { ok: true });
  assert.deepEqual(uploads, ["one", "two", "two"], "The first picture was not uploaded again");
  assert.deepEqual(said, [["", ["id-one", "id-two"]]], "An empty text is fine with pictures");
  const locked = await sendRoomMessage({ ...input, uploaded: new Map(), upload: async () => { throw new MultiplayerError(403, "images_locked", "plan"); } });
  assert.deepEqual(locked, { ok: false, reason: "images_locked" }, "A plan refusal is told apart");
});

test("The picture endpoints: upload sends the compressed data, reading asks with the uploader and gets the bytes", async () => {
  const sent: any[] = [];
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    sent.push(body);
    if (body.action === "uploadImage") return new Response(JSON.stringify({ id: "pic-1" }), { status: 200 });
    return body.imageId === "gone" ? new Response(JSON.stringify({ reason: "image_not_found" }), { status: 404 }) : new Response(new Blob(["bytes"], { type: "image/png" }), { status: 200 });
  }) as typeof fetch;
  const auth = { accessToken: "token" };
  assert.equal(await uploadImage(auth, "r1", { mediaType: "image/jpeg", data: "AAAA" }), "pic-1");
  assert.equal(await (await fetchImage(auth, ref("p1"))).text(), "bytes");
  await assert.rejects(fetchImage(auth, ref("gone")), (error: unknown) => error instanceof MultiplayerError && error.status === 404);
  assert.deepEqual(sent[0], { action: "uploadImage", roomId: "r1", mediaType: "image/jpeg", data: "AAAA" });
  assert.deepEqual(sent[1], { action: "image", roomId: "r1", uploaderId: "u1", imageId: "p1" });
});

test("A message that names a missing picture is reported as a notice and clears the sending bubble", () => {
  let state: RoomLiveState = { ...initialRoomState(), sending: { "client-1aaaa": "" } };
  state = applyFrame(state, { type: "error", reason: "image_missing", clientId: "client-1aaaa" });
  assert.deepEqual(state.sending, {});
  assert.equal(state.notices[0].reason, "image_missing");
});

test("The picture cache isolates the room, uploader and image even when IDs are repeated", async () => {
  const loaded: unknown[] = [];
  const cache = new RoomImageCache(async item => { loaded.push(item); return new Blob(["x"]); }, { create: () => `blob:${loaded.length}`, revoke: () => {} });
  const a = await cache.get(ref("same"));
  const b = await cache.get({ ...ref("same"), uploaderId: "u2" });
  const c = await cache.get({ ...ref("same"), roomId: "r2" });
  assert.equal(new Set([a, b, c]).size, 3);
  assert.equal(loaded.length, 3);
  cache.release();
});

/** Real React hook mounts, with only the network/browser boundaries replaced. */
async function roomHookDom() {
  const { mount, window } = await import("./support-dom.ts");
  Object.defineProperty(globalThis, "window", { value: window, configurable: true });
  const React = await import("react");
  const sockets: TestSocket[] = [];
  class TestSocket {
    readyState = 0;
    sent: any[] = [];
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: ((event: { code: number }) => void) | null = null;
    onerror = null;
    url: string;
    constructor(url: string) { this.url = url; sockets.push(this); }
    send(data: string) { this.sent.push(JSON.parse(data)); }
    close() { this.readyState = 3; }
    open() { this.readyState = 1; this.onopen?.(); }
    frame(data: unknown) { this.onmessage?.({ data: JSON.stringify(data) }); }
    drop() { this.readyState = 3; this.onclose?.({ code: 1006 }); }
  }
  // JSDOM does not provide media queries; RoomView now mounts the voice
  // button's reduced-motion subscription, including its attribute observer.
  const previousMedia = Object.getOwnPropertyDescriptor(window, "matchMedia");
  const previousObserver = Object.getOwnPropertyDescriptor(globalThis, "MutationObserver");
  Object.defineProperty(window, "matchMedia", { configurable: true, value: (media: string) => ({
    media, matches: false, addEventListener() {}, removeEventListener() {},
  }) });
  Object.defineProperty(globalThis, "MutationObserver", { configurable: true, value: window.MutationObserver });
  const previousCreate = URL.createObjectURL, previousRevoke = URL.revokeObjectURL;
  let nextUrl = 0;
  URL.createObjectURL = () => `blob:room-test-${nextUrl++}`;
  URL.revokeObjectURL = () => {};
  const previousSocket = Object.getOwnPropertyDescriptor(globalThis, "WebSocket");
  const previousCustomEvent = Object.getOwnPropertyDescriptor(globalThis, "CustomEvent");
  Object.defineProperty(globalThis, "CustomEvent", { value: window.CustomEvent, configurable: true });
  Object.defineProperty(globalThis, "WebSocket", { value: TestSocket, configurable: true });
  return { mount, window, React, sockets, restore: () => {
    URL.createObjectURL = previousCreate; URL.revokeObjectURL = previousRevoke;
    if (previousMedia) Object.defineProperty(window, "matchMedia", previousMedia); else Reflect.deleteProperty(window, "matchMedia");
    if (previousObserver) Object.defineProperty(globalThis, "MutationObserver", previousObserver); else Reflect.deleteProperty(globalThis, "MutationObserver");
    if (previousSocket) Object.defineProperty(globalThis, "WebSocket", previousSocket); else Reflect.deleteProperty(globalThis, "WebSocket");
    if (previousCustomEvent) Object.defineProperty(globalThis, "CustomEvent", previousCustomEvent); else Reflect.deleteProperty(globalThis, "CustomEvent");
  } };
}

test("useRoom mounts, queues image IDs offline, resends the same IDs on reconnect, and clears them on acknowledgement and room change", async () => {
  const { mount, React, sockets, restore } = await roomHookDom();
  const { useRoom } = await import("../src/multiplayer/useRoom.ts");
  let roomId = "r1", runtime!: ReturnType<typeof useRoom>;
  globalThis.fetch = (async () => new Response(JSON.stringify({ socket: `/socket?room=${roomId}` }))) as typeof fetch;
  function Probe() { runtime = useRoom(roomId, "u1", { accessToken: "fixture" }, { remember: false }); return null; }
  const view = await mount(() => React.createElement(Probe));
  try {
    const ids = ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"];
    await React.act(async () => { runtime.say("look", undefined, ids); });
    assert.equal(sockets[0].sent.length, 0, "Connecting: kept in hook state");
    await React.act(async () => { sockets[0].open(); });
    const first = sockets[0].sent.find(frame => frame.type === "say");
    assert.deepEqual(first.images, ids);
    await React.act(async () => { sockets[0].drop(); });
    await React.act(async () => { await new Promise(resolve => setTimeout(resolve, RECONNECT_DELAYS_MS[0] + 50)); });
    await React.act(async () => { sockets[1].open(); });
    assert.deepEqual(sockets[1].sent.find(frame => frame.type === "say"), first, "Same client ID and image IDs");
    await React.act(async () => { sockets[1].frame({ type: "message", message: { ...human(1, first.clientId), images: [{ id: ids[0], uploaderId: "u1", mediaType: "image/png" }] } }); });
    assert.deepEqual(runtime.state.sending, {});
    const { saveRoster, readRoster } = await import("../src/teammates/rosterStorage.ts");
    saveRoster("u1", { version: 1, members: [{ id: "mate-00000001", role: "classmate", name: "Annie", personality: "", speakingStyle: "", baseline: "", strengths: "", weaknesses: "", learningPace: "",
      state: { level: "", learner: "", memory: ["old"] } }] });
    await React.act(async () => { sockets[1].frame({ type: "memory", items: [{ seq: 2, speaker: "mate-00000001", state: JSON.stringify({ remember: ["new private memory"] }), at: "x" }] }); });
    assert.deepEqual(readRoster("u1").members[0].state?.memory, ["old"], "remember:false still suppresses new private memories");
    roomId = "r2";
    await view.rerender();
    assert.equal(sockets[1].readyState, 3, "Old connection stopped");
    await React.act(async () => { sockets[2].open(); });
    assert.deepEqual(sockets[2].sent, [{ type: "hello", after: 0 }], "No old room image/message is carried into the new room");
  } finally { view.unmount(); restore(); }
});

async function imageHookModules() {
  const { createServer } = await import("vite");
  const { default: react } = await import("@vitejs/plugin-react");
  const { resolve } = await import("node:path");
  const root = new URL("../", import.meta.url).pathname;
  const entitlement = resolve(root, "src/account/EntitlementProvider.tsx");
  const compression = resolve(root, "src/images/imageCompression.ts");
  const vite = await createServer({ root, cacheDir: "/tmp/studywam-multiplayer-client-vite", configFile: false, envFile: false, define: { "import.meta.env.VITE_SUPABASE_URL": JSON.stringify(""), "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("") }, server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", logLevel: "silent",
    optimizeDeps: { noDiscovery: true, include: [] }, plugins: [react(), {
      name: "room-image-io-boundaries", enforce: "pre",
      load(id) {
        if (id === entitlement) return 'export const useEntitlement = () => ({ canUploadImages: true, allFreeMode: true, entitlement: { planKey: "free" } });';
        if (id === compression) return 'export const readImagesAsCompressedBase64 = async files => ({ images: files.map(file => ({ base64: "AAAA", dataUrl: "data:image/png;base64,AAAA", mediaType: "image/png", blob: file })), errors: [] });';
      },
    }] });
  // Also close when module loading or mounting throws before a test enters its finally block.
  test.after(() => vite.close());
  return { vite };
}

test("useRoomImageCache releases URLs on room/account changes, unmount and StrictMode remount", async () => {
  const { mount, React, restore } = await roomHookDom();
  const { vite } = await imageHookModules();
  const { useRoomImageCache } = await vite.ssrLoadModule("/src/multiplayer/useRoomImages.ts");
  const created: string[] = [], revoked: string[] = [];
  const previousCreate = URL.createObjectURL, previousRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => { const url = `blob:hook-${created.length}`; created.push(url); return url; };
  URL.revokeObjectURL = url => { revoked.push(url); };
  globalThis.fetch = (async () => new Response("image bytes")) as typeof fetch;
  let roomId = "r1", owner = "u1", cache: InstanceType<typeof RoomImageCache>;
  function Probe() { cache = useRoomImageCache({ accessToken: "fixture" }, roomId, owner).cache; return null; }
  const view = await mount(() => React.createElement(React.StrictMode, null, React.createElement(Probe)));
  try {
    await cache!.get(ref("a"));
    roomId = "r2"; await view.rerender();
    assert.deepEqual(revoked, ["blob:hook-0"]);
    await cache!.get({ ...ref("a"), roomId });
    owner = "u2"; await view.rerender();
    assert.deepEqual(revoked, ["blob:hook-0", "blob:hook-1"]);
    await cache!.get({ ...ref("a"), roomId });
    view.unmount();
    assert.deepEqual(revoked, created);
  } finally { URL.createObjectURL = previousCreate; URL.revokeObjectURL = previousRevoke; await vite.close(); restore(); }
});

test("The room composer preuploads on selection, allows editing while preparing, and keeps failed drafts until an explicit retry", async () => {
  const { mount, window, React, sockets, restore } = await roomHookDom();
  const { vite } = await imageHookModules();
  const { default: RoomView } = await vite.ssrLoadModule("/src/multiplayer/RoomView.tsx");
  const room = { id: "r1", title: "Room", hostId: "u1", status: "open", teacher: { name: "Teacher" }, members: [{ userId: "u1", nickname: "Ann", role: "host", teammates: [] }] };
  let finish!: (response: Response) => void, uploads = 0;
  globalThis.fetch = (async (_url, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (body.action === "uploadImage") { uploads++; return new Promise<Response>(resolve => { finish = resolve; }); }
    return new Response(JSON.stringify(body.action === "ticket" ? { socket: "/socket" } : { room }));
  }) as typeof fetch;
  let currentRoom = "r1";
  const view = await mount(() => React.createElement(RoomView, { roomId: currentRoom, ownerId: "u1", auth: { accessToken: "fixture" }, remember: false, onBack: () => {}, onLeft: () => {} }));
  try {
    await React.act(async () => { sockets[0].open(); });
    const input = view.find("textarea") as HTMLTextAreaElement;
    const edit = (value: string) => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
    };
    await React.act(async () => { edit("@Tea"); });
    const fileInput = view.find('input[type="file"]');
    Object.defineProperty(fileInput, "files", { configurable: true, value: [new window.File(["image"], "image.png", { type: "image/png" })] });
    await React.act(async () => { fileInput.dispatchEvent(new window.Event("change", { bubbles: true })); });
    assert.equal(uploads, 1, "Selection starts uploading without submitting");
    assert.equal(view.findAll(".msc-teammates-attachments img").length, 1);
    assert.equal(input.disabled, false);
    assert.equal((view.find(".msc-mention-picker button") as HTMLButtonElement).disabled, false);
    assert.equal((fileInput as HTMLInputElement).disabled, false);
    assert.equal((view.find('button[type="submit"]') as HTMLButtonElement).disabled, true);
    await React.act(async () => { edit("@Teacher still typing"); });
    const paste = new window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { items: [{ kind: "file", type: "image/png", getAsFile: () => new window.File(["new"], "new.png", { type: "image/png" }) }] } });
    await React.act(async () => { input.dispatchEvent(paste); });
    assert.equal(view.findAll(".msc-teammates-attachments img").length, 2, "Pasting remains available during preparation");
    await React.act(async () => { (view.findAll(".msc-room-attachment > button.msc-btn-ghost")[1] as HTMLButtonElement).click(); });
    await React.act(async () => { view.find("form").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
    assert.equal(sockets[0].sent.filter(frame => frame.type === "say").length, 0, "Not ready: no message is sent");
    await React.act(async () => { finish(new Response(JSON.stringify({ reason: "r2_write_failed" }), { status: 503 })); });
    assert.equal(input.value, "@Teacher still typing");
    assert.equal(uploads, 1, "Removed queued attachment never uploads");
    assert.equal(view.findAll('.msc-room-attachment[data-state="failed"]').length, 1);
    await React.act(async () => { view.find("form").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
    assert.equal(uploads, 1, "Submitting does not implicitly retry a failed attachment");
    await React.act(async () => { (view.find('.msc-room-attachment button.msc-btn-text') as HTMLButtonElement).click(); });
    assert.equal(uploads, 2);
    await React.act(async () => { finish(new Response(JSON.stringify({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }))); });
    assert.equal(view.findAll('.msc-room-attachment[data-state="ready"]').length, 1);
    assert.equal(sockets[0].sent.filter(frame => frame.type === "say").length, 0, "Readiness does not auto-send");
    await React.act(async () => { view.find("form").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
    assert.equal(uploads, 2, "Sending uses the ID already uploaded");
    assert.equal(input.value, "");
    assert.equal(view.findAll(".msc-teammates-attachments img").length, 0);
    assert.deepEqual(sockets[0].sent.find(frame => frame.type === "say").images, ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"]);
    await React.act(async () => { fileInput.dispatchEvent(new window.Event("change", { bubbles: true })); });
    assert.equal(uploads, 3);
    currentRoom = "r2"; room.id = currentRoom;
    await view.rerender();
    await React.act(async () => { sockets[1].open(); });
    await React.act(async () => { finish(new Response(JSON.stringify({ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" }))); });
    assert.equal(sockets[1].sent.filter(frame => frame.type === "say").length, 0, "A late upload cannot send into the next room");
    assert.equal(view.findAll(".msc-teammates-attachments img").length, 0, "The old draft does not cross rooms");
    const nextInput = view.find("textarea") as HTMLTextAreaElement;
    await React.act(async () => {
      sockets[1].drop();
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(nextInput, "offline draft");
      nextInput.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    await React.act(async () => { view.find("form").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
    assert.equal(nextInput.value, "offline draft", "Offline submission preserves the draft");
  } finally { view.unmount(); await vite.close(); restore(); }
});

test("room diagrams render and failed cards prepare an addressed draft only while writable",async()=>{
  const {mount,window,React,sockets,restore}=await roomHookDom();
  const {vite}=await imageHookModules();
  const {default:RoomView}=await vite.ssrLoadModule("/src/multiplayer/RoomView.tsx");
  const {multiplayerCopy}=await vite.ssrLoadModule("/src/copy/multiplayer.ts");
  const {MULTIPLAYER_TEXT_MAX}=await import("../shared/multiplayerProtocol.ts");
  let currentRoom="r1";
  const room={id:"r1",title:"Room",hostId:"u1",status:"open",teacher:{name:"Ms Li"},members:[{userId:"u1",nickname:"Ann",role:"host",teammates:[]}]};
  globalThis.fetch=(async(_url,init)=>{const body=init?.body?JSON.parse(String(init.body)):{};return new Response(JSON.stringify(body.action==="ticket"?{socket:"/socket"}:body.action==="uploadImage"?{reason:"upload_failed"}:{room:{...room,id:currentRoom}}),body.action==="uploadImage"?{status:503}:{});}) as typeof fetch;
  const view=await mount(()=>React.createElement(RoomView,{roomId:currentRoom,ownerId:"u1",auth:{accessToken:"fixture"},remember:false,onBack:()=>{},onLeft:()=>{}}));
  try{
    await React.act(async()=>{sockets[0].open();});
    const valid='<diagram>{"schemaVersion":1,"type":"plot","title":"Line","alt":"A straight line","x":[0,2],"fns":[{"expr":"x+1","label":"Line","role":"given"}]}</diagram>';
    const failed='Failed: <diagram>{"alt":"","rejected":true}</diagram>';
    await React.act(async()=>{sockets[0].frame({type:"message",message:{...ai(1,"teacher"),text:`A line: ${valid}`}});sockets[0].frame({type:"message",message:{...ai(2,"teacher"),text:failed}});sockets[0].frame({type:"message",message:{...ai(3,"mate-00000001"),text:failed}});});
    assert.equal(view.findAll("figure.msc-diagram").length,3);
    assert.equal(view.findAll(".msc-diagram-failed").length,2);
    assert.equal(view.findAll(".msc-diagram-failed button").length,1,"A departed AI cannot be named from an old card");
    const fileInput=view.find('input[type="file"]');
    Object.defineProperty(fileInput,"files",{configurable:true,value:[new window.File(["image"],"image.png",{type:"image/png"})]});
    await React.act(async()=>{fileInput.dispatchEvent(new window.Event("change",{bubbles:true}));});
    assert.equal(view.findAll(".msc-teammates-attachments img").length,1);
    const input=view.find("#room-input") as HTMLTextAreaElement;
    const edit=(value:string)=>{Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,"value")!.set!.call(input,value);input.dispatchEvent(new window.Event("input",{bubbles:true}));};
    await React.act(async()=>{edit("My existing question");});
    await view.click(".msc-diagram-failed button");
    await React.act(async()=>{await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));});
    assert.equal(input.value,`My existing question\n${multiplayerCopy.redrawRequest("Ms Li")}`);
    assert.equal(view.findAll(".msc-teammates-attachments img").length,1,"Redraw leaves the existing attachment in the draft");
    assert.ok(window.document.activeElement===input);
    assert.equal(sockets[0].sent.filter(frame=>frame.type==="say").length,0);
    await React.act(async()=>{edit("x".repeat(MULTIPLAYER_TEXT_MAX));});
    await view.click(".msc-diagram-failed button");
    assert.equal(input.value,"x".repeat(MULTIPLAYER_TEXT_MAX),"an overlong draft is retained without clipping");
    await React.act(async()=>{sockets[0].drop();});
    assert.equal(view.findAll(".msc-diagram-failed button").length,0);
    currentRoom="r2";await view.rerender();
    assert.equal((view.find("#room-input") as HTMLTextAreaElement).value,"");
    assert.equal(sockets[1].sent.filter(frame=>frame.type==="say").length,0);
  }finally{view.unmount();await vite.close();restore();}
});


test("Caps restore from welcome, distinguish default and unlimited, accept confirmed remote updates and preserve owner notices", async () => {
  const { roomOwnerCap } = await import("../shared/multiplayerCaps.ts");
  let state = applyFrame(initialRoomState(), { type: "welcome", userId: "u1", status: "open", latest: 0, online: [], caps: { u1: null, u2: 200 } });
  assert.equal(roomOwnerCap(state.caps, "u1"), null);
  assert.equal(roomOwnerCap(state.caps, "absent"), 15);
  state = applyFrame(state, { type: "cap", ownerId: "u1", perHour: 1 });
  assert.equal(state.caps.u1, 1);
  state = applyFrame(state, { type: "notice", reason: "owner_cap", speaker: "teacher", ownerId: "u1", perHour: 1 });
  assert.deepEqual({ ...state.notices[0], key: "x" }, { key: "x", reason: "owner_cap", speaker: "teacher", ownerId: "u1", perHour: 1 });
  state = applyFrame(state, { type: "welcome", userId: "u1", status: "open", latest: 0, online: [] });
  assert.deepEqual(state.caps, {}, "Old welcome frames remain compatible");
});

test("useRoom cap requests await matching owner broadcasts and fail on send, error, disconnect, close, timeout or room/account change", async () => {
  const { mount, React, sockets, restore } = await roomHookDom();
  const { useRoom, ROOM_CAP_CONFIRM_MS } = await import("../src/multiplayer/useRoom.ts");
  let roomId = "r1", owner = "u1", runtime!: ReturnType<typeof useRoom>;
  let expire!: () => void;
  const originalTimeout = globalThis.setTimeout;
  globalThis.setTimeout = ((fn: () => void, ms: number, ...args: unknown[]) => {
    if (ms === ROOM_CAP_CONFIRM_MS) { expire = fn; return originalTimeout(fn, 300_000); }
    return originalTimeout(fn, ms, ...args);
  }) as typeof setTimeout;
  globalThis.fetch = (async () => new Response(JSON.stringify({ socket: "/socket" }))) as typeof fetch;
  function Probe() { runtime = useRoom(roomId, owner, { accessToken: "fixture" }, { remember: false }); return null; }
  const view = await mount(() => React.createElement(Probe));
  let pending!: Promise<boolean>;
  const request = async (value: number | null) => { await React.act(async () => { pending = runtime.setCap(value); }); };
  try {
    assert.equal(await runtime.setCap(1), false, "Not connected");
    await React.act(async () => { sockets[0].open(); sockets[0].frame({ type: "welcome", userId: owner, status: "open", latest: 0, online: [owner], caps: { u1: 15 } }); });
    await request(null);
    let settled = false; void pending.then(() => { settled = true; });
    assert.equal(settled, false, "A successful socket write does not confirm the setting");
    assert.equal(await runtime.setCap(2), false, "Concurrent saves are rejected");
    await React.act(async () => { sockets[0].frame({ type: "cap", ownerId: "other", perHour: null }); sockets[0].frame({ type: "cap", ownerId: owner, perHour: 2 }); });
    assert.equal(settled, false, "Other owners and other values do not acknowledge this request");
    await React.act(async () => { sockets[0].frame({ type: "cap", ownerId: owner, perHour: null }); });
    assert.equal(await pending, true);
    assert.equal(runtime.state.caps.u1, null);
    await request(null);
    await React.act(async () => { sockets[0].frame({ type: "cap", ownerId: owner, perHour: null }); });
    assert.equal(await pending, true, "An unchanged setting can still be confirmed");
    const send = sockets[0].send;
    sockets[0].send = () => { throw new Error("down"); };
    await request(3); assert.equal(await pending, false);
    sockets[0].send = send;
    await request(3);
    await React.act(async () => { sockets[0].frame({ type: "error", reason: "invalid_frame" }); });
    assert.equal(await pending, false);
    await request(3);
    await React.act(async () => { expire(); });
    assert.equal(await pending, false);
    assert.equal(runtime.state.caps.u1, null, "Failed requests retain the last confirmed cap");
    await React.act(async () => { sockets[0].frame({ type: "cap", ownerId: owner, perHour: 3 }); });
    assert.equal(runtime.state.caps.u1, 3, "A late authoritative update is still applied");
    await request(4);
    await React.act(async () => { sockets[0].drop(); });
    assert.equal(await pending, false);
    roomId = "r2"; await view.rerender();
    await React.act(async () => { sockets[1].open(); });
    await request(5);
    const oldExpire = expire;
    roomId = "r3"; await view.rerender();
    assert.equal(await pending, false);
    await React.act(async () => { sockets[2].open(); });
    await request(6);
    await React.act(async () => { oldExpire(); sockets[1].frame({ type: "cap", ownerId: owner, perHour: 6 }); });
    assert.equal(runtime.state.caps.u1, undefined, "Old room callbacks are ignored");
    owner = "u2"; await view.rerender();
    assert.equal(await pending, false);
    await React.act(async () => { sockets[3].open(); });
    await request(7);
    await React.act(async () => { sockets[3].frame({ type: "closed" }); });
    assert.equal(await pending, false);
    assert.equal(await runtime.setCap(7), false);
    roomId = "r4"; await view.rerender();
    await React.act(async () => { sockets[4].open(); });
    await request(8);
    await React.act(async () => { sockets[4].onclose?.({ code: 4003 }); });
    assert.equal(await pending, false, "Removal cancels a pending save");
    assert.equal(runtime.state.status, "removed");
  } finally { view.unmount(); globalThis.setTimeout = originalTimeout; restore(); }
});

test("RoomCapSettings confirms saves, rolls failures and disconnects back, follows remote values and validates the range", async () => {
  const { mount, window, React, restore } = await roomHookDom();
  const { vite } = await imageHookModules();
  const { default: RoomCapSettings } = await vite.ssrLoadModule("/src/multiplayer/RoomCapSettings.tsx");
  const { multiplayerCopy: copy } = await vite.ssrLoadModule("/src/copy/multiplayer.ts");
  let value: number | null = 15, disabled = false, finish!: (ok: boolean) => void;
  const requested: (number | null)[] = [];
  const onSave = (next: number | null) => { requested.push(next); return new Promise<boolean>(resolve => { finish = resolve; }); };
  const view = await mount(() => React.createElement(RoomCapSettings, { value, disabled, host: true, onSave }));
  const number = () => view.find('input[type="number"]') as HTMLInputElement;
  const checkbox = () => view.find('input[type="checkbox"]') as HTMLInputElement;
  const change = async (next: string) => { await React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(number(), next);
    number().dispatchEvent(new window.Event("input", { bubbles: true }));
  }); };
  try {
    assert.equal(number().value, "15");
    assert.ok(view.html().includes(copy.capHostHint));
    for (const next of ["0", "201", "1.5", ""]) {
      await change(next); assert.equal((view.find("button") as HTMLButtonElement).disabled, true);
    }
    await change("200"); await view.click("button");
    assert.deepEqual(requested, [200]);
    assert.equal(number().disabled, true);
    assert.ok(view.html().includes(copy.capSaving));
    assert.equal(view.html().includes(copy.capSaved), false);
    await React.act(async () => { finish(false); });
    assert.equal(number().value, "15");
    assert.ok(view.html().includes(copy.capSaveFailed));
    await view.click('input[type="checkbox"]'); await view.click("button");
    assert.deepEqual(requested, [200, null]);
    value = null; await view.rerender();
    await React.act(async () => { finish(true); });
    assert.equal(checkbox().checked, true);
    assert.ok(view.html().includes(copy.capSaved));
    value = 1; await view.rerender();
    assert.equal(checkbox().checked, false); assert.equal(number().value, "1");
    await change("20"); await view.click("button");
    disabled = true; await view.rerender();
    assert.equal(number().value, "1");
    assert.ok(view.html().includes(copy.capSaveFailed));
    await React.act(async () => { finish(true); });
    assert.equal(view.html().includes(copy.capSaved), false, "A late save cannot replace disconnect failure");
    disabled = false; await view.rerender();
    await change("2"); await view.click("button");
    view.unmount();
    await React.act(async () => { finish(true); });
  } finally { if (view.container.isConnected) view.unmount(); await vite.close(); restore(); }
});

test("RoomView exposes only the current member's cap controls and shows owner-cap notices in the message log", async () => {
  const { mount, React, sockets, restore } = await roomHookDom();
  const { vite } = await imageHookModules();
  const { default: RoomView } = await vite.ssrLoadModule("/src/multiplayer/RoomView.tsx");
  const { multiplayerCopy: copy } = await vite.ssrLoadModule("/src/copy/multiplayer.ts");
  const room = { id: "r1", title: "Room", hostId: "u1", status: "open", teacher: { name: "Teacher" }, members: [
    { userId: "u1", nickname: "Ann", role: "host", teammates: [] }, { userId: "u2", nickname: "Ben", role: "member", teammates: [] }] };
  globalThis.fetch = (async (_url, init) => new Response(JSON.stringify((init?.body ? JSON.parse(String(init.body)) : {}).action === "ticket" ? { socket: "/socket" } : { room }))) as typeof fetch;
  const view = await mount(() => React.createElement(RoomView, { roomId: "r1", ownerId: "u1", auth: { accessToken: "fixture" }, remember: false, onBack: () => {}, onLeft: () => {} }));
  try {
    await React.act(async () => { sockets[0].open(); sockets[0].frame({ type: "welcome", userId: "u1", status: "open", latest: 0, online: ["u1", "u2"], caps: { u1: null, u2: 1 } }); });
    await view.click('[aria-controls="room-panel"]');
    assert.equal(view.findAll(".msc-room-cap").length, 1);
    assert.equal((view.find('.msc-room-cap input[type="checkbox"]') as HTMLInputElement).checked, true);
    await React.act(async () => { sockets[0].frame({ type: "notice", reason: "owner_cap", speaker: "teacher", ownerId: "u2", perHour: 1 }); });
    assert.ok(view.find('[role="log"]').textContent?.includes(copy.capReached("Teacher", "Ben", 1)));
    await React.act(async () => { sockets[0].frame({ type: "notice", reason: "owner_cap", speaker: "teacher", ownerId: "departed-private-id", perHour: 2 }); });
    assert.ok(view.find('[role="log"]').textContent?.includes(copy.capReached("Teacher", copy.capMember, 2)));
    assert.equal(view.html().includes("departed-private-id"), false);
    await React.act(async () => { sockets[0].frame({ type: "closed" }); });
    assert.equal((view.find('.msc-room-cap input[type="checkbox"]') as HTMLInputElement).disabled, true);
  } finally { view.unmount(); await vite.close(); restore(); }
});


test("RoomCapSettings with the real hook waits for confirmation and rolls back at the confirmation deadline", async () => {
  const { mount, window, React, sockets, restore } = await roomHookDom();
  const { vite } = await imageHookModules();
  const { useRoom, ROOM_CAP_CONFIRM_MS } = await vite.ssrLoadModule("/src/multiplayer/useRoom.ts");
  const { default: RoomCapSettings } = await vite.ssrLoadModule("/src/multiplayer/RoomCapSettings.tsx");
  const { multiplayerCopy: copy } = await vite.ssrLoadModule("/src/copy/multiplayer.ts");
  const { roomOwnerCap } = await vite.ssrLoadModule("/shared/multiplayerCaps.ts");
  const originalTimeout = globalThis.setTimeout;
  let deadline!: () => void;
  globalThis.setTimeout = ((fn: () => void, ms: number, ...args: unknown[]) => {
    if (ms === ROOM_CAP_CONFIRM_MS) { deadline = fn; return originalTimeout(fn, 300_000); }
    return originalTimeout(fn, ms, ...args);
  }) as typeof setTimeout;
  globalThis.fetch = (async () => new Response(JSON.stringify({ socket: "/socket" }))) as typeof fetch;
  function Probe() {
    const runtime = useRoom("r1", "u1", { accessToken: "fixture" }, { remember: false });
    return React.createElement(RoomCapSettings, { value: roomOwnerCap(runtime.state.caps, "u1"), disabled: runtime.state.status !== "open", host: false, onSave: runtime.setCap });
  }
  const view = await mount(() => React.createElement(Probe));
  const number = () => view.find('input[type="number"]') as HTMLInputElement;
  const change = async (next: string) => { await React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(number(), next);
    number().dispatchEvent(new window.Event("input", { bubbles: true }));
  }); };
  try {
    await React.act(async () => { sockets[0].open(); sockets[0].frame({ type: "welcome", userId: "u1", status: "open", latest: 0, online: ["u1"], caps: { u1: 15 } }); });
    await change("2"); await view.click("button");
    assert.equal(view.html().includes(copy.capSaved), false);
    assert.equal(number().disabled, true);
    await React.act(async () => { sockets[0].frame({ type: "cap", ownerId: "u1", perHour: 2 }); });
    assert.equal(number().value, "2");
    assert.ok(view.html().includes(copy.capSaved));
    await change("3"); await view.click("button");
    await React.act(async () => { deadline(); });
    assert.equal(number().value, "2");
    assert.ok(view.html().includes(copy.capSaveFailed), "The hook's actual deadline causes the component to restore confirmed state");
    await React.act(async () => { sockets[0].frame({ type: "cap", ownerId: "u1", perHour: 3 }); });
    assert.equal(number().value, "3", "A late authoritative update remains visible");
    await change("4"); await view.click("button");
    await React.act(async () => { sockets[0].drop(); });
    assert.equal(number().value, "3");
    assert.ok(view.html().includes(copy.capSaveFailed));
  } finally { view.unmount(); globalThis.setTimeout = originalTimeout; await vite.close(); restore(); }
});
