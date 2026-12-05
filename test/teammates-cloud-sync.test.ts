import test from "node:test";
import assert from "node:assert/strict";
import { syncTeammates, type TeammatesBaseline, type TeammatesSyncDependencies } from "../src/cloud/teammatesSync.ts";
import { teammatesCloudFixture } from "./support-teammates-cloud.ts";
import { emptyClassroom, validClassroom, type TeammateClassroom, type TeammateMessage } from "../shared/teammates.ts";
import { addRosterMember, emptyRoster, type TeammateRoster } from "../shared/teammateRoster.ts";
import { defaultTeacherProfile, type TeacherBotProfile } from "../shared/botProfiles.ts";
import type { TeammateImage } from "../src/teammates/teammateImages.ts";

const at = (n: number) => new Date(Date.UTC(2026, 9, 16, 0, 0, n)).toISOString();
const SESSION = "mates-0123456789abcdef0123456789abcdef";
const say = (n: number, extra: Partial<TeammateMessage> = {}): TeammateMessage => n % 2
  ? { id: `msg-${n}`, role: "assistant", speaker: "mate-0000a001", text: `reply ${n}`, at: at(n), ...extra }
  : { id: `msg-${n}`, role: "user", text: `question ${n}`, at: at(n), ...extra };

type Server = Awaited<ReturnType<typeof teammatesCloudFixture>>;
/** One simulated device: its own rooms, roster, teacher, pictures and sync baselines; the server is shared. */
function device(server: Server, plan: { writable: boolean; images: boolean }) {
  const rooms = new Map<string, TeammateClassroom>(), pictures = new Map<string, TeammateImage[]>(), baselines = new Map<string, TeammatesBaseline>();
  const state = { roster: emptyRoster() as TeammateRoster, damaged: false, teacher: null as TeacherBotProfile | null, teacherUpdatedAt: null as string | null, puts: [] as string[], looks: { looks: {} as Record<string, any>, updatedAt: null as string | null } };
  const d: TeammatesSyncDependencies = {
    ownerId: "alice", ...plan, signal: new AbortController().signal,
    request: async body => { if (body.action === "teammates_put") state.puts.push(String(body.conversationId)); return server.request(body); },
    upload: async (hash, blob) => { await server.asset(hash, blob); },
    download: async hash => (await server.asset(hash)).blob(),
    baseline: async (id, value) => { if (value) baselines.set(id, structuredClone(value)); return structuredClone(baselines.get(id) || {}); },
    looksLocal: () => structuredClone(state.looks),
    applyLooks: async (looks, updatedAt) => { state.looks = { looks: structuredClone(looks), updatedAt }; },
    rosterLocal: () => ({ roster: state.roster, damaged: state.damaged, teacher: state.teacher, teacherUpdatedAt: state.teacherUpdatedAt }),
    applyRoster: async (roster, teacher) => {
      if (roster) {
        for (const member of state.roster.members) if (!roster.members.some(next => next.id === member.id)) rooms.delete(`mates-of-${member.id}`);
        state.roster = roster;
      }
      if (teacher) { state.teacher = teacher.profile; state.teacherUpdatedAt = teacher.updatedAt; }
    },
    listRooms: async () => [...rooms].map(([sessionId, room]) => ({ sessionId, room: structuredClone(room) })),
    readRoom: async sessionId => ({ room: structuredClone(rooms.get(sessionId) || null) }),
    writeRoom: async (sessionId, expected, next) => {
      assert.deepEqual(rooms.get(sessionId) || null, expected, "Writes are compare-and-swap");
      assert.ok(validClassroom(next)); rooms.set(sessionId, structuredClone(next));
    },
    readImages: async (sessionId, messageId) => pictures.get(`${sessionId}/${messageId}`) || [],
    saveImages: async (sessionId, messageId, images) => { pictures.set(`${sessionId}/${messageId}`, images); },
  };
  const sync = async () => { const errors = await syncTeammates(d); assert.deepEqual(errors, []); };
  return { d, rooms, pictures, state, sync };
}
const pro = { writable: true, images: true }, plus = { writable: true, images: false }, free = { writable: false, images: false };

test("two devices: roster, a long discussion and its pictures arrive; afterwards only the changed segment is written", async () => {
  const server = await teammatesCloudFixture();
  const a = device(server, pro), b = device(server, pro);
  a.state.roster = { ...addRosterMember(emptyRoster(), "Mia", "top"), updatedAt: at(1) };
  a.state.teacher = { ...defaultTeacherProfile("en"), teachingStyle: "Gentle" }; a.state.teacherUpdatedAt = at(1);
  const messages = Array.from({ length: 250 }, (_, n) => say(n, n === 4 ? { images: 1 } : {}));
  a.rooms.set(SESSION, { ...emptyClassroom(), calls: 125, messages });
  a.pictures.set(`${SESSION}/msg-4`, [{ blob: new Blob(["exact cell bytes"], { type: "image/jpeg" }), mediaType: "image/jpeg" }]);
  await a.sync();
  assert.deepEqual(a.state.puts.sort(), ["tm:roster", `tm:${SESSION}`, `tm:${SESSION}:0`, `tm:${SESSION}:1`].sort());

  await b.sync();
  assert.equal(b.state.roster.members[0].name, "Mia"); assert.equal(b.state.teacher?.teachingStyle, "Gentle");
  assert.deepEqual(b.rooms.get(SESSION)!.messages.map(m => m.id), messages.map(m => m.id));
  assert.equal(b.rooms.get(SESSION)!.calls, 125);
  assert.equal(await b.pictures.get(`${SESSION}/msg-4`)![0].blob.text(), "exact cell bytes", "The picture arrives byte for byte");
  assert.deepEqual(b.state.puts, [], "Pulling alone writes nothing back");

  const room = b.rooms.get(SESSION)!;
  b.rooms.set(SESSION, { ...room, revision: room.revision + 1, calls: 126, messages: [...room.messages, say(250)] });
  await b.sync();
  assert.deepEqual(b.state.puts.sort(), [`tm:${SESSION}`, `tm:${SESSION}:1`].sort(), "Only the last segment and the head are written");
  await a.sync();
  assert.equal(a.rooms.get(SESSION)!.messages.at(-1)!.id, "msg-250");
  assert.equal(a.rooms.get(SESSION)!.calls, 126);
});

test("a new conversation started on one device reaches the other; a device that only opened the chat adopts the cloud copy", async () => {
  const server = await teammatesCloudFixture();
  const a = device(server, pro), b = device(server, pro), c = device(server, pro);
  a.rooms.set(SESSION, { ...emptyClassroom(), calls: 2, messages: [say(0), say(1)] });
  await a.sync(); await b.sync();
  c.rooms.set(SESSION, emptyClassroom()); // opened before its first sync: no start time, nothing said
  await c.sync();
  assert.deepEqual(c.rooms.get(SESSION)!.messages.map(m => m.id), ["msg-0", "msg-1"], "The just-opened room does not replace the history");
  await a.sync();
  assert.equal(a.rooms.get(SESSION)!.messages.length, 2, "…and the cloud still has it");

  b.rooms.set(SESSION, emptyClassroom(at(500))); // "New conversation" on b
  await b.sync(); await a.sync();
  assert.deepEqual([a.rooms.get(SESSION)!.messages.length, a.rooms.get(SESSION)!.epoch], [0, b.rooms.get(SESSION)!.epoch]);
});

test("plans: Plus stores text and keeps pictures stored before; free only reads; the newer roster wins", async () => {
  const server = await teammatesCloudFixture();
  const a = device(server, pro), p = device(server, plus), f = device(server, free);
  a.rooms.set(SESSION, { ...emptyClassroom(), messages: [say(0, { images: 1 }), say(1)] });
  a.pictures.set(`${SESSION}/msg-0`, [{ blob: new Blob(["pic"], { type: "image/jpeg" }), mediaType: "image/jpeg" }]);
  await a.sync(); await p.sync();
  const room = p.rooms.get(SESSION)!;
  p.rooms.set(SESSION, { ...room, revision: room.revision + 1, messages: [...room.messages, say(2, { images: 1 }), say(3)] });
  p.pictures.set(`${SESSION}/msg-2`, [{ blob: new Blob(["plus pic"], { type: "image/jpeg" }), mediaType: "image/jpeg" }]);
  await p.sync();
  const fresh = device(server, pro);
  await fresh.sync();
  assert.equal(fresh.rooms.get(SESSION)!.messages.length, 4, "Plus wrote the new messages");
  assert.equal(await fresh.pictures.get(`${SESSION}/msg-0`)![0].blob.text(), "pic", "The Pro picture is still referenced");
  assert.equal(fresh.pictures.get(`${SESSION}/msg-2`), undefined, "Plus did not upload its picture");

  await f.sync();
  assert.equal(f.rooms.get(SESSION)!.messages.length, 4, "Free accounts can still read back");
  const local = f.rooms.get(SESSION)!;
  f.rooms.set(SESSION, { ...local, revision: local.revision + 1, messages: [...local.messages, say(4)] });
  await f.sync();
  assert.deepEqual(f.state.puts, [], "…but never write");

  a.state.roster = { ...addRosterMember(emptyRoster(), "Old", "middle"), updatedAt: at(10) };
  await a.sync();
  p.state.roster = { ...addRosterMember(emptyRoster(), "New", "top"), updatedAt: at(20) };
  await p.sync(); await a.sync();
  assert.equal(a.state.roster.members[0].name, "New", "The roster changed last wins");
});

test("a device whose stored roster is damaged never uploads its salvaged copy over the cloud roster", async () => {
  const server = await teammatesCloudFixture();
  const a = device(server, pro), b = device(server, pro);
  a.state.roster = { ...addRosterMember(addRosterMember(emptyRoster(), "Mia", "top"), "Kai"), updatedAt: at(1) };
  await a.sync();
  // b's own copy failed validation (say, a newer app's field): it salvaged nothing usable and stamped no change.
  b.state.damaged = true; b.state.roster = { ...emptyRoster(), updatedAt: at(2) };
  await b.sync();
  assert.ok(!b.state.puts.includes("tm:roster"), "the damaged copy is not uploaded");
  const c = device(server, pro);
  await c.sync();
  assert.deepEqual(c.state.roster.members.map(member => member.name), ["Mia", "Kai"], "the cloud roster is intact");
});

test("picked looks travel in their own document; the newer side wins; a removed teammate's look is dropped; the roster document is untouched", async () => {
  const server = await teammatesCloudFixture();
  const a = device(server, pro), b = device(server, pro);
  const look = { face: 2, hair: 6, eyes: 1, mouth: 2, extra: 3 };
  a.state.roster = { ...addRosterMember(emptyRoster(), "Mia", "top", "female"), updatedAt: at(1) };
  const id = a.state.roster.members[0].id;
  a.state.looks = { looks: { [id]: look }, updatedAt: at(2) };
  await a.sync();
  assert.ok(a.state.puts.includes("tm:looks"));
  await b.sync();
  assert.deepEqual(b.state.looks.looks[id], look, "the look arrives on the second device");
  assert.ok(!("look" in b.state.roster.members[0]), "the roster itself never carries it");
  // b picks another face later: it wins on a.
  const other = { ...look, face: 0 };
  b.state.looks = { looks: { [id]: other }, updatedAt: at(5) };
  await b.sync(); await a.sync();
  assert.deepEqual(a.state.looks.looks[id], other);
  // Looks of teammates that are not in the roster are not uploaded.
  a.state.looks = { looks: { [id]: other, "mate-deadbeef": look }, updatedAt: at(8) };
  await a.sync(); await b.sync();
  assert.deepEqual(Object.keys(b.state.looks.looks), [id]);
  // Nothing picked anywhere: no looks document at all.
  const fresh = device(await teammatesCloudFixture(), pro);
  await fresh.sync();
  assert.ok(!fresh.state.puts.includes("tm:looks"));
});

test("one picture that fails to download or verify is skipped: the rest syncs and the missing picture is retried next round", async () => {
  const server = await teammatesCloudFixture();
  const a = device(server, pro), b = device(server, pro);
  a.rooms.set(SESSION, { ...emptyClassroom(), messages: [say(0, { images: 1 }), say(1), say(2, { images: 1 }), say(3)] });
  a.pictures.set(`${SESSION}/msg-0`, [{ blob: new Blob(["first"], { type: "image/jpeg" }), mediaType: "image/jpeg" }]);
  a.pictures.set(`${SESSION}/msg-2`, [{ blob: new Blob(["second"], { type: "image/jpeg" }), mediaType: "image/jpeg" }]);
  await a.sync();

  const download = b.d.download;
  let broken = true, failed = false;
  b.d.download = async hash => {
    if (broken && !failed) { failed = true; throw new Error("network"); } // first picture: the request fails
    return broken ? new Blob(["tampered"], { type: "image/jpeg" }) : download(hash); // second: the hash does not match
  };
  await b.sync();
  assert.deepEqual(b.rooms.get(SESSION)!.messages.map(m => m.id), ["msg-0", "msg-1", "msg-2", "msg-3"], "The discussion itself still arrives");
  assert.equal(b.pictures.size, 0, "Neither bad picture is stored");

  broken = false;
  await b.sync();
  assert.equal(await b.pictures.get(`${SESSION}/msg-0`)![0].blob.text(), "first", "The next round fetches the missing pictures");
  assert.equal(await b.pictures.get(`${SESSION}/msg-2`)![0].blob.text(), "second");
  b.d.download = async () => { throw new Error("must not download again"); };
  await b.sync(); // nothing is missing any more: no retry
});
