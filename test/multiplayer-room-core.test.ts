import test from "node:test";
import assert from "node:assert/strict";
import { RoomCore, CLOSE_CODES, ROOM_AI_DELIVERY_DELAYS_MS, ROOM_AI_RECOVERY_DELAYS_MS, ROOM_AI_TURNS_FOR_OTHERS_PER_HOUR, ROOM_SELF_EXPIRY_MS, ROOM_TICKET_TTL_MS, ROOM_TOUCH_INTERVAL_MS, type RoomIdentity, type RoomSocket, type RoomStorage } from "../cloudflare/api/multiplayer/roomCore.ts";
import type { RoomImagePorts } from "../cloudflare/api/multiplayer/roomImages.ts";
import { TransientStudyTaskError } from "../cloudflare/api/teammates/studyTaskTransient.ts";
import { MULTIPLAYER_BACKFILL_PAGE, MULTIPLAYER_RATE, parseClientFrame, type RoomMessage, type ServerFrame } from "../shared/multiplayerProtocol.ts";

/** Durable Object storage as a sorted map. */
function memoryStorage() {
  const data = new Map<string, unknown>();
  let alarm: number | undefined;
  const storage: RoomStorage & { data: Map<string, unknown>; alarm: () => number | undefined } = {
    data, alarm: () => alarm,
    get: async <T,>(key: string) => structuredClone(data.get(key)) as T | undefined,
    put: async (key, value) => { data.set(key, structuredClone(value)); },
    delete: async key => data.delete(key),
    list: async <T,>({ prefix, startAfter, limit = Infinity }: { prefix: string; startAfter?: string; limit?: number }) =>
      new Map([...data.entries()].filter(([key]) => key.startsWith(prefix) && (!startAfter || key > startAfter)).sort(([a], [b]) => a < b ? -1 : 1).slice(0, limit) as [string, T][]),
    deleteAll: async () => { data.clear(); },
    setAlarm: async at => { alarm = at; },
  };
  return storage;
}
type Fake = RoomSocket & { frames: ServerFrame[]; closed?: { code: number; reason: string } };
const person = (userId: string, nickname = userId): RoomIdentity => ({ userId, nickname, role: userId === "host" ? "host" : "member" });
function room(options: { now?: () => number; images?: RoomImagePorts; indexMessage?: (roomId: string, cast: any, message: RoomMessage) => Promise<void> } = {}) {
  const storage = memoryStorage(), sockets: Fake[] = [], touched: number[] = [];
  let n = 0;
  const core = new RoomCore(storage, () => sockets.filter(socket => !socket.closed), { now: options.now, images: options.images, indexMessage: options.indexMessage, newId: () => `id${String(++n).padStart(20, "0")}`,
    touch: async (_roomId, at) => { touched.push(at.getTime()); } });
  const connect = async (identity: RoomIdentity) => {
    const socket: Fake = { identity, frames: [], send: text => socket.frames.push(JSON.parse(text)), close: (code, reason) => { socket.closed = { code, reason }; } };
    sockets.push(socket);
    await core.connected(socket);
    return socket;
  };
  const say = (socket: Fake, text: string, clientId = `client-${Math.random().toString(36).slice(2, 12)}`, extra: Record<string, unknown> = {}) =>
    core.message(socket, JSON.stringify({ type: "say", clientId, text, ...extra }));
  return { storage, core, connect, say, touched };
}
const last = (socket: Fake) => socket.frames.at(-1)!;

test("Tickets: issued for a member, good once and for a minute", async () => {
  let now = 1_000_000;
  const { core, storage } = room({ now: () => now });
  const ticket = await core.issueTicket("room-1", person("ben"), "open");
  assert.match(ticket, /^[A-Za-z0-9]{16,64}$/);
  assert.equal(storage.alarm(), now + ROOM_SELF_EXPIRY_MS, "Self-expiry pushed back");
  assert.deepEqual(await core.redeemTicket(ticket), person("ben"));
  assert.equal(await core.redeemTicket(ticket), null, "Once");
  const late = await core.issueTicket("room-1", person("ben"), "open");
  now += ROOM_TICKET_TTL_MS + 1;
  assert.equal(await core.redeemTicket(late), null, "Expired");
  assert.equal(await core.redeemTicket("../../meta"), null);
});

test("Connecting sends a welcome and tells everyone who is online", async () => {
  const { core, connect } = room();
  await core.issueTicket("room-1", person("host"), "open");
  const host = await connect(person("host"));
  assert.deepEqual(host.frames[0], { type: "welcome", userId: "host", status: "open", latest: 0, online: ["host"], quiet: {}, caps: {} });
  const ben = await connect(person("ben"));
  assert.deepEqual(last(host), { type: "presence", online: ["host", "ben"] });
  assert.equal(ben.frames[0].type, "welcome");
  ben.closed = { code: 1000, reason: "bye" };
  core.disconnected();
  assert.deepEqual(last(host), { type: "presence", online: ["host"] });
});

test("A message is numbered, stored and sent to everyone; a resend with the same client id is not duplicated", async () => {
  const { core, connect, say, storage } = room();
  await core.issueTicket("room-1", person("host"), "open");
  const host = await connect(person("host", "Host")), ben = await connect(person("ben", "Ben"));
  await say(ben, "  why is it 3?  ", "client-aaaaaaaa");
  const frame = last(host) as Extract<ServerFrame, { type: "message" }>;
  assert.equal(frame.type, "message");
  assert.deepEqual({ ...frame.message, at: "" }, { seq: 1, id: "msg-id00000000000000000002", at: "", kind: "human", userId: "ben", nickname: "Ben", text: "why is it 3?", clientId: "client-aaaaaaaa" });
  assert.deepEqual(last(ben), frame, "The sender gets it too (its confirmation)");
  const before = host.frames.length;
  await say(ben, "why is it 3?", "client-aaaaaaaa");
  assert.equal(host.frames.length, before, "Not sent again to the others");
  assert.deepEqual(last(ben), frame, "The sender gets the stored one back");
  assert.equal([...storage.data.keys()].filter(key => key.startsWith("msg:")).length, 1);
});

test("Index callback sees persisted messages and current members; its failure does not stop the room", async () => {
  const seen: Array<{ roomId: string; members: string[]; seq: number; stored: boolean; broadcast: boolean }> = [];
  let made: ReturnType<typeof room>;
  let host: Fake;
  made = room({ indexMessage: async (roomId, cast, message) => {
    seen.push({ roomId, members: cast.members.map((member: any) => member.userId), seq: message.seq,
      stored: made.storage.data.has(`msg:${String(message.seq).padStart(10, "0")}`),
      broadcast: host.frames.some(frame => frame.type === "message" && frame.message.seq === message.seq) });
    throw new Error("D1 unavailable");
  } });
  await made.core.issueTicket("room-1", person("host"), "open");
  await made.storage.put("cast", { title: "Room", members: [{ userId: "host" }, { userId: "ben" }] });
  host = await made.connect(person("host"));
  await made.say(host, "first", "client-index001");
  await made.core.evict(["ben"]);
  await made.say(host, "second", "client-index002");
  await made.say(host, "second", "client-index002");
  assert.deepEqual(seen, [
    { roomId: "room-1", members: ["host", "ben"], seq: 1, stored: true, broadcast: true },
    { roomId: "room-1", members: ["host"], seq: 2, stored: true, broadcast: true },
  ]);
  assert.equal([...made.storage.data.keys()].filter(key => key.startsWith("msg:")).length, 2);
  assert.ok(made.storage.alarm(), "AI scheduling still occurs");
});

test("Refusals: malformed frames, empty or long text, too fast, a closed room", async () => {
  const { core, connect, say } = room();
  await core.issueTicket("room-1", person("host"), "open");
  const ben = await connect(person("ben"));
  await core.message(ben, "not json");
  assert.deepEqual(last(ben), { type: "error", reason: "invalid_frame" });
  await core.message(ben, JSON.stringify({ type: "say", clientId: "short", text: "hi" }));
  assert.deepEqual(last(ben), { type: "error", reason: "invalid_frame" }, "A client id must be long enough to be unique");
  await say(ben, "   ", "client-empty000");
  assert.deepEqual(last(ben), { type: "error", reason: "invalid_frame", clientId: "client-empty000" });
  await say(ben, "x".repeat(2001), "client-long0000");
  assert.deepEqual(last(ben), { type: "error", reason: "text_too_long", clientId: "client-long0000" });
  for (let n = 0; n < MULTIPLAYER_RATE.messages; n++) await say(ben, `m${n}`);
  await say(ben, "one more", "client-fast0000");
  assert.deepEqual(last(ben), { type: "error", reason: "rate_limited", clientId: "client-fast0000" });
  await core.close();
  assert.deepEqual(last(ben), { type: "closed" });
  await say(ben, "after", "client-after000");
  assert.deepEqual(last(ben), { type: "error", reason: "room_closed", clientId: "client-after000" });
  await core.message(ben, JSON.stringify({ type: "ping" }));
  assert.deepEqual(last(ben), { type: "pong" });
});

test("Reconnecting: everything after the last message it had, page by page", async () => {
  let now = 0;
  const { core, connect, say } = room({ now: () => (now += MULTIPLAYER_RATE.windowMs) });
  await core.issueTicket("room-1", person("host"), "open");
  const host = await connect(person("host"));
  const total = MULTIPLAYER_BACKFILL_PAGE + 5;
  for (let n = 1; n <= total; n++) await say(host, `message ${n}`);
  const back = await connect(person("ben"));
  assert.equal((back.frames[0] as Extract<ServerFrame, { type: "welcome" }>).latest, total);
  await core.message(back, JSON.stringify({ type: "hello", after: 3 }));
  const pages = back.frames.filter(frame => frame.type === "messages") as Extract<ServerFrame, { type: "messages" }>[];
  assert.deepEqual(pages.map(page => [page.messages.length, page.more]), [[MULTIPLAYER_BACKFILL_PAGE, true], [total - 3 - MULTIPLAYER_BACKFILL_PAGE, false]]);
  assert.deepEqual(pages.flatMap(page => page.messages.map(message => message.seq)), Array.from({ length: total - 3 }, (_, i) => i + 4));
  await core.message(back, JSON.stringify({ type: "hello", after: total }));
  assert.deepEqual(last(back), { type: "messages", messages: [], more: false });
});

test("A quote must point at an earlier message", async () => {
  const { core, connect, say } = room();
  await core.issueTicket("room-1", person("host"), "open");
  const host = await connect(person("host"));
  await say(host, "first");
  await say(host, "reply", "client-quote0001", { quote: { seq: 1, text: "first" } });
  assert.deepEqual(((last(host) as Extract<ServerFrame, { type: "message" }>).message as Extract<RoomMessage, { kind: "human" }>).quote, { seq: 1, text: "first" });
  await say(host, "odd", "client-quote0002", { quote: { seq: 99, text: "future" } });
  assert.equal(((last(host) as Extract<ServerFrame, { type: "message" }>).message as Extract<RoomMessage, { kind: "human" }>).quote, undefined);
});

test("Activity reaches the database at most every few minutes", async () => {
  let now = 10 * ROOM_TOUCH_INTERVAL_MS;
  const { core, connect, say, touched } = room({ now: () => now });
  await core.issueTicket("room-1", person("host"), "open");
  const host = await connect(person("host"));
  await say(host, "a"); now += 1000; await say(host, "b");
  assert.equal(touched.length, 1);
  now += ROOM_TOUCH_INTERVAL_MS;
  await say(host, "c");
  assert.equal(touched.length, 2);
});

test("Eviction closes only that member's sockets; purging closes all and deletes everything", async () => {
  const { core, connect, say, storage } = room();
  await core.issueTicket("room-1", person("host"), "open");
  const host = await connect(person("host")), ben = await connect(person("ben")), benPhone = await connect(person("ben"));
  await say(host, "hello");
  core.evict(["ben"]);
  assert.deepEqual([ben.closed?.code, benPhone.closed?.code, host.closed], [CLOSE_CODES.removed, CLOSE_CODES.removed, undefined]);
  await core.purge();
  assert.equal(host.closed?.code, CLOSE_CODES.purged);
  assert.deepEqual([...storage.data.entries()], [["purged", true]]);
});

test("parseClientFrame keeps only the known fields", () => {
  assert.equal(parseClientFrame(JSON.stringify({ type: "say", clientId: "client-0001", text: "x", userId: "someone-else" })), null, "No identity from the client");
  assert.equal(parseClientFrame(JSON.stringify({ type: "hello", after: -1 })), null);
  assert.equal(parseClientFrame("x".repeat(9000)), null);
  assert.deepEqual(parseClientFrame(JSON.stringify({ type: "hello", after: 5 })), { type: "hello", after: 5 });
});

const mate = (n: number, name: string) => ({ id: `mate-0000000${n}` as const, role: "classmate" as const, name, personality: "", speakingStyle: "", baseline: "",
  strengths: "", weaknesses: "", learningPace: "", aptitude: "middle" as const, gender: "female" as const });
const roomCast = { title: "Fractions", hostId: "host", teacher: { id: "teacher" as const, role: "teacher" as const, name: "Ms Li", personality: "", speakingStyle: "", teachingStyle: "" },
  members: [{ userId: "host", nickname: "Hana", role: "host" as const, teammates: [mate(1, "Annie")] }, { userId: "ben", nickname: "Ben", role: "member" as const, teammates: [mate(2, "Bob")] }] };
const replyOf = (text: string, state?: Record<string, unknown>) => ({ statusCode: 200, body: JSON.stringify({ content: [{ type: "text", text: state ? `${text}\n<mate-state>${JSON.stringify(state)}</mate-state>` : text }] }) });
/** Reply tasks that answer from `answer(speaker, owner, body)`, recording which account each went to (and the bodies sent). */
function aiPorts(answer: (speaker: string, ownerId: string, body: Record<string, any>) => ReturnType<typeof replyOf> | null | "busy" | Error) {
  const calls: string[] = [], bodies = new Map<string, { speaker: string; ownerId: string; body: Record<string, any> }>(), sent: Record<string, any>[] = [];
  return { calls, sent, ports: {
    submit: async (ownerId: string, body: Record<string, any>) => {
      calls.push(`${ownerId}:${body.teammate.id}`);
      sent.push(body);
      bodies.set(body.jobId, { speaker: body.teammate.id, ownerId, body });
      const result = answer(body.teammate.id, ownerId, body);
      if (result === "busy") return { status: "waiting_for_previous" };
      if (result instanceof Error) throw result;
      return { status: "queued" };
    },
    waitFor: async (ownerId: string, jobId: string) => { const job = bodies.get(jobId)!; const result = answer(job.speaker, ownerId, job.body); return result === "busy" || result instanceof Error ? null : result; },
  } };
}
async function aiRoom(answer: Parameters<typeof aiPorts>[0], images?: RoomImagePorts) {
  let now = Date.parse("2026-10-18T08:00:00.000Z");
  const made = room({ now: () => now, images });
  await made.core.issueTicket("room-1", person("host", "Hana"), "open", roomCast);
  const host = await made.connect(person("host", "Hana")), ben = await made.connect(person("ben", "Ben"));
  const ai = aiPorts(answer);
  const run = async (steps = 10) => { for (let n = 0; n < steps; n++) await made.core.alarm(ai.ports); };
  return { ...made, host, ben, ai, run, advanceToAlarm: () => { now = made.storage.alarm() ?? now; } };
}
test("A temporary room submit failure keeps the task and recovers without submitting twice", async () => {
  let calls = 0;
  const { say, host, core, ai, storage, advanceToAlarm } = await aiRoom(() => ++calls === 1
    ? new TransientStudyTaskError("submit timed out") : replyOf("answer"));
  await say(host, "@Bob help");
  await core.alarm(ai.ports);
  const pending = await storage.get<any>("round");
  assert.ok(pending?.turn);
  assert.equal(ai.sent.length, 1);
  advanceToAlarm();
  await core.alarm(ai.ports);
  assert.equal(ai.sent.length, 1);
  assert.equal(posted(host).filter(message => message.kind === "ai").length, 1);
});
const posted = (socket: Fake) => socket.frames.filter((frame): frame is Extract<ServerFrame, { type: "message" }> => frame.type === "message").map(frame => frame.message);

test("A learner's message: the AIs answer one per alarm, each on its owner's account", async () => {
  const { say, ben, host, ai, run } = await aiRoom(speaker => replyOf(`I am ${speaker}`));
  await say(ben, "how do you add fractions?");
  await run();
  assert.deepEqual(ai.calls, ["ben:mate-00000002", "host:mate-00000001"], "The sender's own teammate first, on the sender's account");
  assert.deepEqual(posted(host).map(message => [message.kind, message.kind === "ai" ? `${message.speaker}@${message.ownerNickname}` : message.text]),
    [["human", "how do you add fractions?"], ["ai", "mate-00000002@Ben"], ["ai", "mate-00000001@Hana"]]);
  assert.deepEqual(host.frames.filter(frame => frame.type === "ai").at(-1), { type: "ai", speaker: null }, "Typing shown, then cleared");
});

test("An AI's state block goes to its owner only, and comes back when the owner reconnects", async () => {
  const { say, ben, host, core, run, connect } = await aiRoom(speaker => replyOf("ok", { remember: [`${speaker} remembers`] }));
  await say(ben, "hi");
  await run();
  const own = ben.frames.filter(frame => frame.type === "memory") as Extract<ServerFrame, { type: "memory" }>[];
  assert.deepEqual(own.flatMap(frame => frame.items.map(item => item.speaker)), ["mate-00000002"]);
  assert.ok(!host.frames.some(frame => frame.type === "memory" && frame.items.some(item => item.speaker === "mate-00000002")), "Not to anyone else");
  assert.ok(!JSON.stringify(posted(host)).includes("remembers"), "Never in a posted message");
  const again = await connect(person("ben", "Ben"));
  await core.message(again, JSON.stringify({ type: "hello", after: 0 }));
  assert.equal((again.frames.at(-1) as Extract<ServerFrame, { type: "memory" }>).items[0].speaker, "mate-00000002");
});

test("An owner out of credits: only their AI stays silent (they are told), the room goes on", async () => {
  const { say, ben, host, run } = await aiRoom((speaker, owner) => owner === "ben" ? { statusCode: 402, body: JSON.stringify({ reason: "token_usage_exhausted" }) } : replyOf(`I am ${speaker}`));
  await say(ben, "hi");
  await run();
  assert.deepEqual(ben.frames.filter(frame => frame.type === "notice"), [{ type: "notice", reason: "ai_quota", speaker: "mate-00000002" }]);
  assert.ok(!host.frames.some(frame => frame.type === "notice"), "Only the owner hears about it");
  assert.deepEqual(posted(host).filter(message => message.kind === "ai").map(message => message.kind === "ai" && message.speaker), ["mate-00000001"]);
});

test("A new message cuts in once the speaker of the moment is done", async () => {
  let made: Awaited<ReturnType<typeof aiRoom>>;
  let cut = false;
  made = await aiRoom(speaker => {
    if (!cut) { cut = true; void made.say(made.host, "wait, a new question"); }
    return replyOf(`I am ${speaker}`);
  });
  await made.say(made.ben, "first question");
  await made.run();
  const speakers = posted(made.host).filter(message => message.kind === "ai").map(message => message.kind === "ai" && message.speaker);
  // Without the cut: Bob, Annie (first round), then Annie, Bob. With it, the first round stops after Bob.
  assert.deepEqual(speakers, ["mate-00000002", "mate-00000001", "mate-00000002"], "The speaker of the moment finishes, then the new round in the new sender's order");
});

test("Busy accounts and slow replies wait and retry the same task; a closed room stops the AIs", async () => {
  let busy = true;
  const { say, ben, host, run, ai, core, storage, advanceToAlarm } = await aiRoom(() => busy ? "busy" : replyOf("done"));
  await say(ben, "hi");
  await run(1);
  assert.ok(storage.alarm()! > Date.parse("2026-10-18T08:00:00.000Z"), "Tried again later");
  busy = false;
  advanceToAlarm();
  await run(1);
  assert.equal(ai.calls[0], ai.calls[1], "The same turn");
  assert.equal(posted(host).filter(message => message.kind === "ai").length, 1);
  await core.close();
  await run(3);
  assert.equal(posted(host).filter(message => message.kind === "ai").length, 1, "No more AI turns after closing");
});

test("A member who leaves takes their teammates out of the room's turns", async () => {
  const { say, ben, host, run, core, ai } = await aiRoom(speaker => replyOf(`I am ${speaker}`));
  await core.evict(["ben"]);
  await say(host, "anyone?");
  await run();
  assert.deepEqual(ai.calls, ["host:mate-00000001"]);
  assert.equal(ben.closed?.code, CLOSE_CODES.removed);
});

test("Someone sending message after message cannot use up another member's credits", async () => {
  let clock = Date.parse("2026-10-18T08:00:00.000Z");
  const made = room({ now: () => (clock += 500) });
  await made.core.issueTicket("room-1", person("host", "Hana"), "open", roomCast);
  const host = await made.connect(person("host", "Hana"));
  await made.connect(person("ben", "Ben"));
  const ai = aiPorts(speaker => replyOf(`I am ${speaker}`));
  for (let n = 0; n < 20; n++) {
    await made.say(host, `question ${n}`);
    for (let step = 0; step < 6; step++) await made.core.alarm(ai.ports);
  }
  const bills = (owner: string) => ai.calls.filter(call => call.startsWith(`${owner}:`)).length;
  assert.equal(bills("host"), 20, "The sender's own teammate answers every time");
  assert.equal(bills("ben"), ROOM_AI_TURNS_FOR_OTHERS_PER_HOUR, "Ben's teammate, billed to Ben, stops at the hourly limit");
});

const quietFrame = (speakers: string[]) => JSON.stringify({ type: "quiet", speakers });
const spoken = (made: { host: Fake }) => posted(made.host).filter(message => message.kind === "ai").map(message => message.kind === "ai" && message.speaker);

test("Quiet frame: stored under the sender, broadcast to everyone, in the welcome; only their own teammates; the host may add the teacher", async () => {
  const { core, host, ben, storage, connect } = await aiRoom(speaker => replyOf(`I am ${speaker}`));
  await core.message(ben, quietFrame(["mate-00000002"]));
  assert.deepEqual(await storage.get("quiet:ben"), ["mate-00000002"]);
  for (const socket of [host, ben]) assert.deepEqual(last(socket), { type: "quiet", ownerId: "ben", speakers: ["mate-00000002"] });
  await core.message(ben, quietFrame(["mate-00000001"]));
  assert.deepEqual(last(ben), { type: "error", reason: "invalid_frame" }, "Not Ben's teammate");
  await core.message(ben, quietFrame(["teacher"]));
  assert.deepEqual(last(ben), { type: "error", reason: "invalid_frame" }, "Only the host has the teacher");
  assert.deepEqual(await storage.get("quiet:ben"), ["mate-00000002"], "Refused frames change nothing");
  await core.message(host, quietFrame(["teacher", "mate-00000001"]));
  assert.deepEqual(await storage.get("quiet:host"), ["teacher", "mate-00000001"]);
  const again = await connect(person("ben", "Ben"));
  assert.deepEqual((again.frames[0] as Extract<ServerFrame, { type: "welcome" }>).quiet, { ben: ["mate-00000002"], host: ["teacher", "mate-00000001"] });
  await core.message(ben, quietFrame([]));
  assert.equal(await storage.get("quiet:ben"), undefined, "An empty list clears it");
  assert.deepEqual(last(host), { type: "quiet", ownerId: "ben", speakers: [] });
});

test("A quiet teammate stays out of the default turn but answers when @-named", async () => {
  const made = await aiRoom(speaker => replyOf(`I am ${speaker}`));
  await made.core.message(made.ben, quietFrame(["mate-00000002"]));
  await made.say(made.ben, "how do you add fractions?");
  await made.run();
  assert.deepEqual(made.ai.calls, ["host:mate-00000001"], "Bob is quiet");
  await made.say(made.host, "@Bob your turn");
  await made.run();
  assert.deepEqual(spoken(made), ["mate-00000001", "mate-00000002"], "Named: Bob answers, on Ben's account");
  assert.equal(made.ai.calls.at(-1), "ben:mate-00000002");
});

test("The quiet teacher cannot be brought in by a teammate, but answers an @", async () => {
  const made = await aiRoom(speaker => replyOf(`I am ${speaker}`, speaker === "teacher" ? undefined : { remember: [], askTeacher: true }));
  await made.say(made.ben, "help");
  await made.run();
  assert.ok(made.ai.calls.some(call => call.endsWith(":teacher")), "Asked in while the switch is off");
  made.ai.calls.length = 0;
  await made.core.message(made.host, quietFrame(["teacher"]));
  await made.say(made.ben, "help again");
  await made.run();
  assert.ok(!made.ai.calls.some(call => call.endsWith(":teacher")), "Quiet: not asked in");
  await made.say(made.ben, "@Ms Li please");
  await made.run();
  assert.ok(made.ai.calls.some(call => call === "host:teacher"), "@-named: answers");
});

test("An offline member's teammates are out of the default turns; @ still makes them speak, on their account", async () => {
  const made = await aiRoom(speaker => replyOf(`I am ${speaker}`));
  made.ben.closed = { code: 1000, reason: "bye" };
  made.core.disconnected();
  await made.say(made.host, "anyone there?");
  await made.run();
  assert.deepEqual(made.ai.calls, ["host:mate-00000001"], "Ben is offline");
  await made.say(made.host, "@Bob are you there?");
  await made.run();
  assert.equal(made.ai.calls.at(-1), "ben:mate-00000002", "Named while offline: answers on Ben's account");
  await made.say(made.host, "@Ms Li hello");
  await made.run();
  assert.equal(made.ai.calls.at(-1), "host:teacher");
});

test("Offline @ turns for others count against the owner's hourly limit", async () => {
  let clock = Date.parse("2026-10-18T08:00:00.000Z");
  const made = room({ now: () => (clock += 500) });
  await made.core.issueTicket("room-1", person("host", "Hana"), "open", roomCast);
  const host = await made.connect(person("host", "Hana"));
  const ai = aiPorts(speaker => replyOf(`I am ${speaker}`));
  for (let n = 0; n < 20; n++) {
    await made.say(host, `@Bob question ${n}`);
    for (let step = 0; step < 4; step++) await made.core.alarm(ai.ports);
  }
  assert.equal(ai.calls.filter(call => call.startsWith("ben:")).length, ROOM_AI_TURNS_FOR_OTHERS_PER_HOUR);
});

test("A member leaving clears their quiet list", async () => {
  const { core, ben, storage } = await aiRoom(speaker => replyOf(`I am ${speaker}`));
  await core.message(ben, quietFrame(["mate-00000002"]));
  await core.evict(["ben"]);
  assert.equal(await storage.get("quiet:ben"), undefined);
});

/** The private bucket as a map of key to media type; `read` returns the key as the data so a test can see which picture went. */
function imageStore() {
  const items = new Map<string, string>(), removed: string[][] = [];
  let failing = false;
  const ports: RoomImagePorts = {
    head: async key => items.has(key) ? { mediaType: items.get(key)! } : null,
    read: async key => items.has(key) ? { mediaType: items.get(key)!, base64: `data:${key}` } : null,
    list: async prefix => [...items.keys()].filter(key => key.startsWith(prefix)),
    remove: async keys => { if (failing) throw new Error("r2 down"); removed.push([...keys]); for (const key of keys) items.delete(key); },
  };
  return { items, removed, ports, fail: () => { failing = true; } };
}
const PIC = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", PIC2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", PIC3 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const keyOf = (userId: string, id: string, roomId = "room-1") => `${userId}/multiplayer-images/${roomId}/${id}`;

test("parseClientFrame: pictures are ids (UUIDs, no repeats, at most four, not an empty list)", () => {
  const frame = (images: unknown) => parseClientFrame(JSON.stringify({ type: "say", clientId: "client-0001", text: "", images }));
  assert.deepEqual(frame([PIC, PIC2]), { type: "say", clientId: "client-0001", text: "", images: [PIC, PIC2] });
  for (const bad of [[], ["../x"], [PIC, PIC], [PIC, PIC2, PIC3, "dddddddd-dddd-4ddd-8ddd-dddddddddddd", "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"], "x", [1]]) assert.equal(frame(bad), null);
});

test("A message with pictures: each must be one the sender uploaded to this room; the text may be empty", async () => {
  const bucket = imageStore();
  const { core, connect, say, storage } = room({ images: bucket.ports });
  await core.issueTicket("room-1", person("host"), "open");
  const host = await connect(person("host")), ben = await connect(person("ben"));
  bucket.items.set(keyOf("host", PIC), "image/png");
  await say(host, "", "client-picture1", { images: [PIC] });
  const { seq, kind, userId, text, images } = (last(ben) as Extract<ServerFrame, { type: "message" }>).message as Extract<RoomMessage, { kind: "human" }>;
  assert.deepEqual({ seq, kind, userId, text, images }, { seq: 1, kind: "human", userId: "host", text: "", images: [{ id: PIC, mediaType: "image/png", uploaderId: "host" }] },
    "The media type is the stored one, the uploader the sender");
  // Someone else's picture (it sits under the other person's prefix), one that was never uploaded, and a picture from another room.
  bucket.items.set(keyOf("host", PIC2, "room-2"), "image/png");
  for (const [who, id] of [[ben, PIC], [host, PIC2], [host, PIC3]] as const) {
    await say(who, "look", `client-${who.identity.userId}-${id.slice(0, 4)}`, { images: [id] });
    assert.deepEqual(last(who), { type: "error", reason: "image_missing", clientId: `client-${who.identity.userId}-${id.slice(0, 4)}` });
  }
  assert.equal([...storage.data.keys()].filter(key => key.startsWith("msg:")).length, 1, "None of the refused ones was stored");
  await say(host, "", "client-nothing1");
  assert.equal((last(host) as any).reason, "invalid_frame", "No text and no pictures");
});

test("A room without a bucket takes no pictures", async () => {
  const { core, connect, say } = room();
  await core.issueTicket("room-1", person("host"), "open");
  const host = await connect(person("host"));
  await say(host, "look", "client-nobucket", { images: [PIC] });
  assert.equal((last(host) as any).reason, "invalid_frame");
});

test("Purging deletes every picture of the room (sent or not); closing keeps them", async () => {
  const bucket = imageStore();
  const storage = memoryStorage(), withBucket = new RoomCore(storage, () => [], { images: bucket.ports });
  await withBucket.issueTicket("room-1", person("host"), "open", roomCast);
  const host: Fake = { identity: person("host"), frames: [], send: text => host.frames.push(JSON.parse(text)), close: () => {} };
  bucket.items.set(keyOf("host", PIC), "image/png");
  bucket.items.set(keyOf("ben", PIC2), "image/jpeg");              // uploaded, never sent
  bucket.items.set(keyOf("host", PIC3, "room-2"), "image/jpeg");   // another room's
  await withBucket.message(host, JSON.stringify({ type: "say", clientId: "client-picture1", text: "see", images: [PIC] }));
  await withBucket.close();
  assert.equal(bucket.removed.length, 0, "A closed room is still readable: its pictures stay");
  await withBucket.purge();
  assert.deepEqual(bucket.removed.map(keys => keys.sort()), [[keyOf("ben", PIC2), keyOf("host", PIC)]]);
  assert.deepEqual([...bucket.items.keys()], [keyOf("host", PIC3, "room-2")], "Only this room's pictures went");
  assert.deepEqual([...storage.data.entries()], [["purged", true]]);
});

test("A failing picture delete is logged and does not stop the purge", async () => {
  const bucket = imageStore();
  const storage = memoryStorage();
  const core = new RoomCore(storage, () => [], { images: bucket.ports });
  await core.issueTicket("room-1", person("host"), "open", roomCast);
  bucket.items.set(keyOf("host", PIC), "image/png");
  bucket.fail();
  const logged: unknown[] = [], original = console.error;
  console.error = (...args: unknown[]) => { logged.push(args); };
  try { await core.purge(); } finally { console.error = original; }
  assert.deepEqual([...storage.data.entries()], [["purged", true]], "Only the permanent purge tombstone remains");
  assert.equal(logged.length, 1);
});

test("The AI is given the pictures of the message that started the round, and only those", async () => {
  const bucket = imageStore();
  const { say, ben, host, ai, run } = await aiRoom(speaker => replyOf(`I am ${speaker}`), bucket.ports);
  bucket.items.set(keyOf("host", PIC), "image/png");
  bucket.items.set(keyOf("ben", PIC2), "image/jpeg");
  await say(host, "@Annie first picture", "client-first001", { images: [PIC] });
  await run();
  const first = ai.sent[0].messages[0].content;
  assert.deepEqual(first.slice(1), [{ type: "image", source: { type: "base64", media_type: "image/png", data: `data:${keyOf("host", PIC)}` } }]);
  assert.equal(first[0].type, "text");
  assert.match(first[0].text, /"learnerImages":1/);
  ai.sent.length = 0;
  await say(ben, "@Bob and this one?", "client-second01", { images: [PIC2] });
  await run();
  const second = ai.sent[0].messages[0].content;
  assert.equal(second.length, 2);
  assert.equal(second[1].source.data, `data:${keyOf("ben", PIC2)}`, "Not the earlier picture");
  assert.match(second[0].text, /\[picture ×1\]/, "The earlier picture is only a mark in the discussion");
  ai.sent.length = 0;
  await say(host, "@Annie only words now", "client-third001");
  await run();
  assert.equal(typeof ai.sent[0].messages[0].content, "string", "A text-only message goes as plain text");
});

test("An owner whose plan takes no pictures: the same turn is asked again once without them, still one turn on the hour", async () => {
  const bucket = imageStore();
  const { say, ben, host, ai, run, storage } = await aiRoom((speaker, _owner, body) => Array.isArray(body.messages[0].content)
    ? { statusCode: 403, body: JSON.stringify({ reason: "images_locked" }) } : replyOf(`I am ${speaker}`), bucket.ports);
  bucket.items.set(keyOf("ben", PIC), "image/png");
  await say(ben, "@Bob what is this?", "client-locked001", { images: [PIC, ] });
  await run();
  assert.equal(ai.sent.length, 2, "Asked, refused, asked again");
  assert.equal(typeof ai.sent[1].messages[0].content, "string");
  assert.match(ai.sent[1].messages[0].content, /came with 1 picture that you cannot see/);
  assert.notEqual(ai.sent[0].jobId, ai.sent[1].jobId, "A new task, the first one failed");
  assert.deepEqual(posted(host).filter(message => message.kind === "ai").map(message => message.kind === "ai" && message.text), ["I am mate-00000002"]);
  assert.deepEqual(ben.frames.filter(frame => frame.type === "notice"), [], "No notice: the retry worked");
  assert.equal((storage.data.get("meta") as any).aiHour.turns, 1, "One turn on the hour, not two");
});

test("A refusal that stays after the retry is a failed turn, not a loop", async () => {
  const bucket = imageStore();
  const { say, ben, ai, run } = await aiRoom(() => ({ statusCode: 403, body: JSON.stringify({ reason: "images_locked" }) }), bucket.ports);
  bucket.items.set(keyOf("ben", PIC), "image/png");
  await say(ben, "@Bob what is this?", "client-locked002", { images: [PIC] });
  await run();
  assert.equal(ai.sent.length, 2, "Once with, once without");
  assert.deepEqual(ben.frames.filter(frame => frame.type === "notice"), [{ type: "notice", reason: "ai_failed", speaker: "mate-00000002" }]);
});

test("Purging remembers departed uploaders across cast replacement, including never-sent uploads", async () => {
  const bucket = imageStore(), { core } = room({ images: bucket.ports });
  await core.issueTicket("room-1", person("host"), "open", roomCast);
  bucket.items.set(keyOf("ben", PIC), "image/png");
  await core.evict(["ben"]);
  await core.issueTicket("room-1", person("host"), "open", { ...roomCast, members: roomCast.members.filter(member => member.userId !== "ben") });
  assert.equal(await core.imageUpload("room-1", "never-connected", PIC2, "begin"), true);
  bucket.items.set(keyOf("never-connected", PIC2), "image/png");
  assert.equal(await core.imageUpload("room-1", "never-connected", PIC2, "complete"), true);
  await core.purge();
  assert.equal(bucket.items.size, 0, "Both uploaders survive even without a message or active cast membership");
});

test("A completed upload must match its persistent registration; purge and close invalidate in-flight uploads", async () => {
  const { core, storage } = room();
  assert.equal(await core.imageUpload("room-1", "host", PIC, "complete"), false);
  assert.equal(await core.imageUpload("room-1", "host", PIC, "begin"), true);
  assert.ok(storage.alarm(), "Uploads without a socket still schedule room expiry");
  assert.equal(await core.imageUpload("room-2", "host", PIC, "complete"), false);
  assert.equal(await core.imageUpload("room-1", "ben", PIC, "complete"), false);
  await core.purge();
  assert.equal(await core.imageUpload("room-1", "host", PIC, "complete"), false, "A write finishing after purge cannot be accepted");
  assert.equal(await core.imageUpload("room-1", "host", PIC2, "begin"), false, "A stale begin cannot revive a purged room");
  const other = room().core;
  assert.equal(await other.imageUpload("room-1", "host", PIC2, "begin"), true);
  await other.close();
  assert.equal(await other.imageUpload("room-1", "host", PIC2, "complete"), false);
  assert.equal(await other.imageUpload("room-1", "host", PIC3, "begin"), false);
});

test("Unreadable trigger images are skipped and never stop an AI turn", async () => {
  const bucket = imageStore();
  const read = bucket.ports.read;
  bucket.ports.read = async key => { if (key.endsWith(PIC)) throw new Error("missing bytes"); return read(key); };
  const { say, ben, ai, run } = await aiRoom(speaker => replyOf(`I am ${speaker}`), bucket.ports);
  bucket.items.set(keyOf("ben", PIC), "image/png"); bucket.items.set(keyOf("ben", PIC2), "image/jpeg");
  await say(ben, "@Bob look", "client-unreadable", { images: [PIC, PIC2] });
  await run();
  assert.equal(ai.sent.length, 1);
  assert.equal(ai.sent[0].messages[0].content.length, 2);
  assert.equal(ai.sent[0].messages[0].content[1].source.data, `data:${keyOf("ben", PIC2)}`);
});

test("Text fallback consumes the same per-owner and room hourly turn", async () => {
  const bucket = imageStore();
  let count = 0;
  const { say, host, ai, run, storage } = await aiRoom(speaker => ++count <= 2 ? { statusCode: 403, body: JSON.stringify({ reason: "images_locked" }) } : replyOf(`I am ${speaker}`), bucket.ports);
  bucket.items.set(keyOf("host", PIC), "image/png");
  await say(host, "@Bob see this", "client-ownerlimit", { images: [PIC] });
  await run();
  assert.equal(ai.sent.length, 2);
  const hour = (storage.data.get("meta") as any).aiHour;
  assert.equal(hour.turns, 1);
  assert.equal(hour.forOthers.ben, 1);
});

test("Purge fences uploads and tickets before awaiting R2, and a new core still rejects stale requests after purge", async () => {
  const bucket = imageStore(), { core, storage } = room({ images: bucket.ports });
  const ticket = await core.issueTicket("room-1", person("host"), "open", roomCast);
  await core.imageUpload("room-1", "host", PIC, "begin");
  bucket.items.set(keyOf("host", PIC), "image/png");
  let release!: () => void, scanning!: () => void;
  const entered = new Promise<void>(resolve => { scanning = resolve; });
  const wait = new Promise<void>(resolve => { release = resolve; });
  const list = bucket.ports.list;
  bucket.ports.list = async prefix => {
    const keys = await list(prefix);
    scanning(); await wait;
    return keys;
  };
  const purging = core.purge();
  await entered;
  assert.equal(await core.imageUpload("room-1", "host", PIC, "complete"), false, "A write finishing after the R2 scan began cannot be confirmed");
  assert.equal(await core.imageUpload("room-1", "host", PIC2, "begin"), false);
  await assert.rejects(core.issueTicket("room-1", person("host"), "open", roomCast), { message: "room_purged" });
  assert.equal(await core.redeemTicket(ticket), null);
  release(); await purging;
  assert.deepEqual([...storage.data.entries()], [["purged", true]]);
  const restarted = new RoomCore(storage, () => [], { images: bucket.ports });
  assert.equal(await restarted.imageUpload("room-1", "host", PIC3, "begin"), false, "The fence is persisted, not an in-process lock");
  await assert.rejects(restarted.issueTicket("room-1", person("host"), "open", roomCast), { message: "room_purged" });
  assert.equal(bucket.items.size, 0);
});

test("An image-only trigger whose bytes cannot be read still asks a nonempty question with the invisible image count", async () => {
  const bucket = imageStore();
  bucket.ports.read = async () => null;
  const { say, ben, ai, run } = await aiRoom(speaker => replyOf(`I am ${speaker}`), bucket.ports);
  bucket.items.set(keyOf("ben", PIC), "image/png");
  await say(ben, "", "client-onlymissing", { images: [PIC] });
  await run();
  assert.ok(ai.sent.length > 0);
  for (const body of ai.sent) {
    assert.equal(typeof body.messages[0].content, "string");
    const input = JSON.parse(body.messages[0].content);
    assert.match(input.question, /^\[picture ×1\]/);
    assert.match(input.question, /came with 1 picture that you cannot see/);
    assert.equal(input.learnerImages, undefined);
  }
});


const capFrame = (perHour: unknown, extra = {}) => JSON.stringify({ type: "cap", perHour, ...extra });
test("Cap frames accept null and integral 1–200 only, without an owner override", () => {
  for (const perHour of [null, 1, 15, 200]) assert.deepEqual(parseClientFrame(capFrame(perHour)), { type: "cap", perHour });
  for (const perHour of [undefined, "15", 0, -1, 201, 1.5, true, {}, []]) assert.equal(parseClientFrame(capFrame(perHour)), null);
  assert.equal(parseClientFrame(capFrame(1, { ownerId: "host" })), null);
});

test("Caps belong to the active socket's member, persist across rebuild, broadcast even unchanged, and hide evicted preferences", async () => {
  const { core, connect, storage } = room();
  await core.issueTicket("r1", person("host"), "open", roomCast);
  const host = await connect(person("host")), ben = await connect(person("ben"));
  await core.message(ben, capFrame(null));
  assert.equal(await storage.get("cap:ben"), null);
  assert.equal(await storage.get("cap:host"), undefined);
  assert.deepEqual(last(host), { type: "cap", ownerId: "ben", perHour: null });
  await core.message(ben, capFrame(null));
  assert.deepEqual(last(ben), { type: "cap", ownerId: "ben", perHour: null }, "Same value is acknowledged");
  const rebuilt = new RoomCore(storage, () => [host, ben]);
  await rebuilt.connected(host);
  assert.deepEqual((host.frames.filter(frame => frame.type === "welcome").at(-1) as any).caps, { ben: null });
  await core.message(ben, capFrame(1, { ownerId: "host" }));
  assert.equal(last(ben).type, "error");
  const old = { ...ben, identity: person("ben") };
  await core.message(old, capFrame(200));
  assert.equal(await storage.get("cap:ben"), null, "An inactive socket cannot change caps");
  await core.evict(["ben"]);
  await core.message(ben, capFrame(200));
  assert.equal(await storage.get("cap:ben"), null);
  await core.connected(host);
  assert.deepEqual((host.frames.filter(frame => frame.type === "welcome").at(-1) as any).caps, {});
  await core.close();
  await core.message(host, capFrame(200));
  assert.deepEqual(last(host), { type: "error", reason: "room_closed" });
  await core.purge();
  assert.equal(await storage.get("cap:ben"), undefined);
  assert.equal(await storage.get("purged"), true);
});

test("Owner limit changes preserve usage and notifications across AIs, settings and object rebuild within the rolling hour", async () => {
  let now = 1_000_000;
  const made = room({ now: () => now });
  const expanded = { ...roomCast, members: [roomCast.members[0], { ...roomCast.members[1], teammates: [mate(2, "Bob"), mate(3, "Cleo")] }] };
  await made.core.issueTicket("r1", person("host"), "open", expanded);
  const host = await made.connect(person("host")), ben = await made.connect(person("ben"));
  let core = made.core;
  const ai = aiPorts(() => replyOf("answer"));
  const run = async () => { for (let n = 0; n < 8; n++) await core.alarm(ai.ports); };
  await core.message(ben, capFrame(1));
  await made.say(host, "@Bob @Cleo"); await run();
  assert.equal(ai.calls.length, 1);
  const notices = () => host.frames.filter(frame => frame.type === "notice" && frame.reason === "owner_cap");
  assert.deepEqual(notices(), [{ type: "notice", reason: "owner_cap", speaker: "mate-00000003", ownerId: "ben", perHour: 1 }]);
  const initial = (await made.storage.get<any>("meta")).aiHour;
  core = new RoomCore(made.storage, () => [host, ben], { now: () => now });
  await core.message(ben, capFrame(2));
  await made.say(host, "@Bob @Cleo"); await run();
  assert.equal(ai.calls.length, 2, "Raised limit adds one answer, not a new budget");
  await core.message(ben, capFrame(1));
  await made.say(host, "@Cleo"); await run();
  assert.equal(ai.calls.length, 2);
  assert.equal(notices().length, 1, "Different speaker, changed cap and rebuilt object do not repeat the notice");
  assert.equal((await made.storage.get<any>("meta")).aiHour.start, initial.start);
  now += 60 * 60_000;
  await made.say(host, "@Bob @Cleo"); await run();
  assert.equal(notices().length, 2, "The next rolling hour can notify again");
});

test("Own messages bypass the owner cap; host limit covers teacher; notifications for different owners are independent", async () => {
  const { core, storage, host, ben, say, run, ai } = await aiRoom(() => replyOf("answer"));
  await core.message(host, capFrame(1)); await core.message(ben, capFrame(1));
  const meta = await storage.get<any>("meta");
  await storage.put("meta", { ...meta, aiHour: { start: meta.expiresAt - ROOM_SELF_EXPIRY_MS, turns: 2, forOthers: { host: 1, ben: 1 } } });
  await say(ben, "@Ms Li"); await run();
  assert.equal(ai.calls.length, 0);
  await say(host, "@Bob"); await run();
  assert.deepEqual(host.frames.filter(frame => frame.type === "notice" && frame.reason === "owner_cap").map(frame => (frame as any).ownerId), ["host", "ben"]);
  await say(ben, "@Bob"); await run();
  assert.deepEqual(ai.calls, ["ben:mate-00000002"]);
  assert.deepEqual((await storage.get<any>("meta")).aiHour.forOthers, { host: 1, ben: 1 });
});

test("Unlimited and 200 preserve the whole-room 60 turn ceiling; cap skips consume no turn", async () => {
  for (const cap of [null, 200]) {
    const { core, storage, host, ben, say, run, ai } = await aiRoom(() => replyOf("answer"));
    await core.message(ben, capFrame(cap));
    const meta = await storage.get<any>("meta");
    await storage.put("meta", { ...meta, aiHour: { start: meta.expiresAt - ROOM_SELF_EXPIRY_MS, turns: 59, forOthers: { ben: 59 } } });
    await say(host, "@Bob"); await run();
    assert.equal(ai.calls.length, 1);
    await say(host, "@Bob"); await run();
    assert.equal(ai.calls.length, 1);
    assert.equal((await storage.get<any>("meta")).aiHour.turns, 60);
  }
  const { core, storage, host, ben, say, run } = await aiRoom(() => replyOf("answer"));
  await core.message(ben, capFrame(1));
  const meta = await storage.get<any>("meta");
  await storage.put("meta", { ...meta, aiHour: { start: meta.expiresAt - ROOM_SELF_EXPIRY_MS, turns: 1, forOthers: { ben: 1 } } });
  await say(host, "@Bob"); await run();
  assert.equal((await storage.get<any>("meta")).aiHour.turns, 1);
  assert.equal((await storage.get<any>("meta")).aiHour.forOthers.ben, 1);
});

test("The alarm plans follow-up against earlier messages only and sends the flag into the AI task", async () => {
  const { core, say, host, ben, run, ai } = await aiRoom(() => replyOf("answer"));
  await say(ben, "@Annie question"); await run();
  await say(host, "@Bob different person's question"); await run();
  await core.message(host, quietFrame(["mate-00000001"]));
  host.closed = { code: 1000, reason: "offline" };
  await say(ben, "continue"); await run();
  const input = JSON.parse(ai.sent.at(-1)!.messages[0].content);
  const inputs = ai.sent.slice(-2).map(body => JSON.parse(body.messages[0].content));
  assert.equal(inputs[0].botProfile.name, "Annie");
  assert.equal(inputs[0].followUp, true);
  assert.equal(input.botProfile.name, "Bob");
});

test("A teacher remains the first follow-up task after a teammate answers the next room message", async () => {
  const { say, ben, run, ai } = await aiRoom(() => replyOf("answer"));
  await say(ben, "@Ms Li how do fractions work?"); await run();
  assert.deepEqual(ai.calls, ["host:teacher"]);
  await say(ben, "Can you explain more?"); await run();
  assert.ok(ai.calls.slice(1).includes("ben:mate-00000002"), "A teammate answered between the teacher and the next question");
  const before = ai.calls.length;
  await say(ben, "And why is that?"); await run();
  assert.equal(ai.calls[before], "host:teacher");
  const input = JSON.parse(ai.sent[before].messages[0].content);
  assert.equal(input.botProfile.name, "Ms Li");
  assert.equal(input.followUp, true);
  assert.equal(input.mayPass, true);
});

const deliveryRoomId = "11111111-1111-4111-8111-111111111111";
const deliveryOwner = "22222222-2222-4222-8222-222222222222";
async function deliveryRoom() {
  let now = Date.parse("2026-11-07T08:00:00Z"), reads = 0, submits = 0;
  const made = room({ now: () => now });
  const cast = { ...roomCast, hostId: deliveryOwner, members: roomCast.members.map(member => ({ ...member, userId: member.userId === "host" ? deliveryOwner : member.userId })) };
  await made.core.issueTicket(deliveryRoomId, person(deliveryOwner), "open", cast);
  const host = await made.connect(person(deliveryOwner));
  let result: ReturnType<typeof replyOf> | null | Error = null;
  const ports = { submit: async () => { submits++; return { status: "queued" }; }, waitFor: async () => { reads++; if (result instanceof Error) throw result; return result; } };
  await made.say(host, "@Annie help"); await made.core.alarm(ports);
  const saved = await made.storage.get<any>("round"), turn = saved.turn;
  const notification = { roomId: deliveryRoomId, ownerId: deliveryOwner, taskId: turn.jobId, capability: turn.capability, status: "succeeded" as const, version: "succeeded:v1" };
  const archive = async () => { await made.storage.put(`late:${turn.jobId}`, { ...saved, turn: { ...turn, recoveryChecks: ROOM_AI_RECOVERY_DELAYS_MS.length, nextCheckAt: undefined } }); await made.storage.delete("round"); };
  const core = () => new RoomCore(made.storage, () => [host], { now: () => now });
  return { ...made, host, ports, turn, notification, archive, core, reads: () => reads, submits: () => submits,
    result: (value: typeof result) => { result = value; }, advance: () => { const next = made.storage.alarm(); if (next !== undefined && next < now + 86_400_000) now = next; }, now: () => now };
}

test("terminal late delivery survives a transient read and a core rebuild without another notification", async () => {
  const f = await deliveryRoom(); await f.archive();
  f.result(new TransientStudyTaskError("temporary projection read"));
  await f.core().taskFinished(f.notification); await f.core().alarm(f.ports);
  const saved = await f.storage.get<any>(`late:${f.turn.jobId}`);
  assert.equal(saved.turn.notificationVersion, "succeeded:v1", "terminal identity must survive failed delivery");
  assert.ok(saved.turn.nextCheckAt > f.now(), "failed terminal delivery schedules its own bounded backoff");
  f.result(replyOf("recovered terminal answer")); f.advance(); await f.core().alarm(f.ports);
  assert.equal(posted(f.host).filter(message => message.text === "recovered terminal answer").length, 1);
  assert.equal(f.submits(), 1);
});

test("terminal delivery retry budget is bounded and hello reopens delivery without resubmitting", async () => {
  const f = await deliveryRoom(); await f.archive(); f.result(new TransientStudyTaskError("projection unavailable"));
  await f.core().taskFinished(f.notification);
  for (let n = 0; n < 12; n++) { await f.core().alarm(f.ports); f.advance(); }
  const reads = f.reads();
  for (let n = 0; n < 3; n++) await f.core().alarm(f.ports);
  assert.equal(f.reads(), reads, "exhausted delivery must stop automatic reads");
  assert.equal(reads, 2 + ROOM_AI_DELIVERY_DELAYS_MS.length, "one initial status read plus terminal delivery and its independent retry budget");
  assert.equal((await f.storage.get<any>(`late:${f.turn.jobId}`)).turn.notificationVersion, "succeeded:v1");
  assert.ok(f.host.frames.some(frame => frame.type === "notice" && frame.reason === "ai_pending"));
  await f.core().message(f.host, JSON.stringify({ type: "hello", after: 0 }));
  await f.core().alarm(f.ports); // another failure must rearm the freshly reset delivery budget
  assert.ok((await f.storage.get<any>(`late:${f.turn.jobId}`)).turn.nextCheckAt > f.now());
  f.result(replyOf("hello recovered answer")); f.advance(); await f.core().alarm(f.ports);
  assert.equal(posted(f.host).filter(message => message.text === "hello recovered answer").length, 1);
  assert.equal(f.submits(), 1);
});

test("404 after confirmed submission remains unknown and never emits ai_failed or resubmits", async () => {
  const f = await deliveryRoom(); f.result({ statusCode: 404, body: JSON.stringify({ reason: "task_not_found" }) });
  f.advance(); await f.core().alarm(f.ports);
  assert.ok(await f.storage.get(`late:${f.turn.jobId}`), "unknown confirmed task retains its recovery identity");
  assert.equal(f.host.frames.some(frame => frame.type === "notice" && frame.reason === "ai_failed"), false);
  await f.core().message(f.host, JSON.stringify({ type: "hello", after: 0 })); await f.core().alarm(f.ports);
  assert.equal(f.submits(), 1);
});

test("an archived notification during an active external await wins over that turn's future recovery alarm", async () => {
  const f = await deliveryRoom();
  const saved = await f.storage.get<any>("round");
  const oldId = "33333333-3333-4333-8333-333333333333";
  await f.storage.put(`late:${oldId}`, { ...saved, turn: { ...saved.turn, jobId: oldId, nextCheckAt: undefined } });
  f.advance();
  await f.core().alarm({ ...f.ports, waitFor: async () => { await f.core().taskFinished({ ...f.notification, taskId: oldId }); return null; } });
  assert.equal(f.storage.alarm(), f.now(), "active recovery must preserve the archived notification's immediate wake");
});

test("a future archived retry cannot postpone immediately runnable current round", async () => {
  const f = await deliveryRoom(); const saved = await f.storage.get<any>("round");
  await f.storage.put(`late:old`, { ...saved, turn: { ...saved.turn, jobId: "old", nextCheckAt: f.now() + 60_000 } });
  f.result(replyOf("active completed")); f.advance(); await f.core().alarm(f.ports);
  await f.core().issueTicket(deliveryRoomId, person(deliveryOwner), "open");
  assert.equal(f.storage.alarm(), f.now(), "idle scheduler compares current and archived work together");
});

test("404 on a confirmed terminal late task parks unknown delivery with its identity and refresh notice", async () => {
  const f = await deliveryRoom(); await f.archive();
  await f.core().taskFinished(f.notification);
  f.result({ statusCode: 404, body: JSON.stringify({ reason: "task_not_found" }) });
  await f.core().alarm(f.ports);
  const parked = await f.storage.get<any>(`late:${f.turn.jobId}`);
  assert.ok(parked?.turn, "confirmed terminal identity must survive an unavailable projection");
  assert.equal(parked.turn.notificationVersion, "succeeded:v1");
  assert.equal(parked.turn.nextCheckAt, undefined, "missing confirmed result parks for explicit refresh recovery");
  assert.equal(parked.turn.notificationPending, false);
  assert.equal(f.host.frames.some(frame => frame.type === "notice" && frame.reason === "ai_failed"), false);
  assert.ok(f.host.frames.some(frame => frame.type === "notice" && frame.reason === "ai_pending"));
  await f.core().message(f.host, JSON.stringify({ type: "hello", after: 0 }));
  f.result(replyOf("recovered after unknown projection")); await f.core().alarm(f.ports);
  assert.equal(posted(f.host).filter(message => message.text === "recovered after unknown projection").length, 1);
  assert.equal(f.submits(), 1);
});

test("a terminal notification fences resubmission after a lost submit receipt and a 404 projection", async () => {
  const f = await deliveryRoom(); await f.archive();
  const key = `late:${f.turn.jobId}`, saved = await f.storage.get<any>(key);
  await f.storage.put(key, { ...saved, turn: { ...saved.turn, submissionConfirmed: false } });
  await f.core().taskFinished(f.notification);
  f.result({ statusCode: 404, body: JSON.stringify({ reason: "task_not_found" }) });
  await f.core().alarm(f.ports);
  await f.core().message(f.host, JSON.stringify({ type: "hello", after: 0 }));
  f.result(replyOf("receipt lost but terminal exists")); await f.core().alarm(f.ports);
  assert.equal(f.submits(), 1, "terminal notification proves existence even when the submit receipt was lost");
  assert.equal(posted(f.host).filter(message => message.text === "receipt lost but terminal exists").length, 1);
  assert.equal(f.host.frames.some(frame => frame.type === "notice" && frame.reason === "ai_failed"), false);
});

test("a terminal notification arriving during a 404 read also fences a lost receipt", async () => {
  const f = await deliveryRoom(), saved = await f.storage.get<any>("round");
  await f.storage.put("round", { ...saved, turn: { ...saved.turn, submissionConfirmed: false } });
  f.advance();
  await f.core().alarm({ ...f.ports, waitFor: async () => {
    await f.core().taskFinished(f.notification);
    return { statusCode: 404, body: JSON.stringify({ reason: "task_not_found" }) };
  } });
  f.result(replyOf("racing terminal answer"));
  await f.core().message(f.host, JSON.stringify({ type: "hello", after: 0 }));
  await f.core().alarm(f.ports);
  assert.equal(f.submits(), 1, "the terminal signal during external await proves existence");
  assert.equal(posted(f.host).filter(message => message.text === "racing terminal answer").length, 1);
});
