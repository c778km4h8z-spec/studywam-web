import test from "node:test";
import assert from "node:assert/strict";
import { syncTeammates as legacySync } from "./legacy/teammatesSync.ts";
import { parseTeammatesCloudId as legacyParse, validateTeammatesDocument as legacyValidate } from "./legacy/teammatesCloud.ts";
import { syncTeammates } from "../src/cloud/teammatesSync.ts";
import type { TeammatesSyncDependencies, TeammatesBaseline } from "../src/cloud/teammatesSync.ts";
import { teammatesCloudFixture } from "./support-teammates-cloud.ts";
import { validClassroom, type TeammateClassroom } from "../shared/teammates.ts";
import { addRosterMember, emptyRoster, validTeammateRoster, type TeammateRoster } from "../shared/teammateRoster.ts";
import type { TeacherBotProfile } from "../shared/botProfiles.ts";

// test/legacy/* are the sync and document code exactly as they were before looks existed (commit 3b98984): they stand in for
// an older app version (an already shipped APK, a web tab that was not reloaded) talking to the same server.

const at = (n: number) => new Date(Date.UTC(2026, 10, 7, 0, 0, n)).toISOString();
type Server = Awaited<ReturnType<typeof teammatesCloudFixture>>;
const look = { face: 2, hair: 6, eyes: 1, mouth: 2, extra: 3 };

function device(server: Server, kind: "new" | "legacy") {
  const rooms = new Map<string, TeammateClassroom>(), baselines = new Map<string, TeammatesBaseline>();
  const state = { roster: emptyRoster() as TeammateRoster, teacher: null as TeacherBotProfile | null, teacherUpdatedAt: null as string | null,
    looks: { looks: {} as Record<string, any>, updatedAt: null as string | null }, puts: [] as string[], gets: [] as string[] };
  const d: TeammatesSyncDependencies = {
    ownerId: "alice", writable: true, images: true, signal: new AbortController().signal,
    request: async body => {
      if (body.action === "teammates_put") state.puts.push(String(body.conversationId));
      if (body.action === "teammates_get") state.gets.push(String(body.conversationId));
      return server.request(body);
    },
    upload: async (hash, blob) => { await server.asset(hash, blob); },
    download: async hash => (await server.asset(hash)).blob(),
    baseline: async (id, value) => { if (value) baselines.set(id, structuredClone(value)); return structuredClone(baselines.get(id) || {}); },
    rosterLocal: () => ({ roster: state.roster, damaged: false, teacher: state.teacher, teacherUpdatedAt: state.teacherUpdatedAt }),
    applyRoster: async (roster, teacher) => { if (roster) state.roster = roster; if (teacher) { state.teacher = teacher.profile; state.teacherUpdatedAt = teacher.updatedAt; } },
    listRooms: async () => [...rooms].map(([sessionId, room]) => ({ sessionId, room: structuredClone(room) })),
    // Like the real device side (useTeammatesSync): a session that is neither in local history nor a conversation of a current
    // roster target (ids are mates-<32 hex>) is not on this device, so readRoom answers null.
    readRoom: async sessionId => rooms.has(sessionId) ? { room: structuredClone(rooms.get(sessionId)!) } : null,
    writeRoom: async (sessionId, _expected, next) => { assert.ok(validClassroom(next)); rooms.set(sessionId, structuredClone(next)); },
    readImages: async () => [], saveImages: async () => {},
    ...(kind === "new" ? { looksLocal: () => structuredClone(state.looks), applyLooks: async (looks: any, updatedAt: string | null) => { state.looks = { looks: structuredClone(looks), updatedAt }; } } : {}),
  };
  const sync = async () => { const errors = await (kind === "new" ? syncTeammates : legacySync)(d); assert.deepEqual(errors, [], `${kind} sync raised errors`); };
  return { state, sync, rooms };
}

test("an older app's code treats a tm:looks row as an unknown discussion: it never downloads it and raises no error", async () => {
  assert.deepEqual(legacyParse("tm:looks"), { kind: "head", sessionId: "looks" }, "the old parser sees a discussion head named looks");
  const server = await teammatesCloudFixture();
  const fresh = device(server, "new"), old = device(server, "legacy");
  fresh.state.roster = { ...addRosterMember(emptyRoster(), "Mia", "top", "female"), updatedAt: at(1) };
  const id = fresh.state.roster.members[0].id;
  fresh.state.looks = { looks: { [id]: look }, updatedAt: at(2) };
  await fresh.sync();
  assert.ok(fresh.state.puts.includes("tm:looks"), "the looks document is in the cloud");
  await old.sync(); // would throw (and the helper assert) if the old code raised on the new row
  assert.ok(!old.state.gets.includes("tm:looks"), "the old code does not even fetch it");
  assert.ok(!old.state.puts.includes("tm:looks"), "the old code never writes it");
  assert.deepEqual(old.state.roster.members.map(m => m.name), ["Mia"], "the roster still reaches the old app");
});

test("the roster the new app writes is exactly the old format: the old validators accept it with no look anywhere", async () => {
  const server = await teammatesCloudFixture();
  const fresh = device(server, "new");
  fresh.state.roster = { ...addRosterMember(emptyRoster(), "Mia", "top", "female"), updatedAt: at(1) };
  fresh.state.looks = { looks: { [fresh.state.roster.members[0].id]: look }, updatedAt: at(2) };
  await fresh.sync();
  const { document } = (await server.request({ action: "teammates_get", conversationId: "tm:roster" })) as { document: any };
  legacyValidate("tm:roster", structuredClone(document));
  assert.ok(validTeammateRoster(document.roster));
  assert.ok(!JSON.stringify(document).includes('"look"'), "no look field in the roster document");
});

test("an older app editing and re-uploading the roster leaves the looks document alone, and the new app keeps the look", async () => {
  const server = await teammatesCloudFixture();
  const fresh = device(server, "new"), old = device(server, "legacy");
  fresh.state.roster = { ...addRosterMember(emptyRoster(), "Mia", "top", "female"), updatedAt: at(1) };
  const id = fresh.state.roster.members[0].id;
  fresh.state.looks = { looks: { [id]: look }, updatedAt: at(2) };
  await fresh.sync();
  await old.sync();
  old.state.roster = { ...old.state.roster, members: old.state.roster.members.map(m => ({ ...m, name: "Mia B" })), updatedAt: at(10) };
  await old.sync();
  assert.ok(old.state.puts.includes("tm:roster") && !old.state.puts.includes("tm:looks"));
  await fresh.sync();
  assert.equal(fresh.state.roster.members[0].name, "Mia B", "the old app's edit reaches the new app");
  assert.deepEqual(fresh.state.looks.looks[id], look, "the picked look survived the old app's upload");
  const again = device(server, "new");
  await again.sync();
  assert.deepEqual(again.state.looks.looks[id], look, "and it is still in the cloud for a new device");
});

test("an older app's roster (no looks anywhere) reaches the new app unchanged and nothing is uploaded for looks", async () => {
  const server = await teammatesCloudFixture();
  const old = device(server, "legacy"), fresh = device(server, "new");
  old.state.roster = { ...addRosterMember(emptyRoster(), "Kai", "middle", "male"), updatedAt: at(1) };
  await old.sync();
  await fresh.sync();
  assert.deepEqual(fresh.state.roster.members.map(m => m.name), ["Kai"]);
  assert.ok(!fresh.state.puts.includes("tm:looks"));
  assert.deepEqual(fresh.state.looks.looks, {});
});
