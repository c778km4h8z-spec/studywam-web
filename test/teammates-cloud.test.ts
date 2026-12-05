import test from "node:test";
import assert from "node:assert/strict";
import { mergeTeammatesRoom, newerSide, parseTeammatesCloudId, teammatesHead, teammatesSegments, teammatesHeadId, teammatesSegmentId, TEAMMATES_SEGMENT,
  validateTeammatesDocument, type TeammatesSegmentDocument } from "../shared/teammatesCloud.ts";
import { emptyClassroom, validClassroom, type TeammateMessage } from "../shared/teammates.ts";
import { addRosterMember, emptyRoster, validTeammateRoster } from "../shared/teammateRoster.ts";
import { defaultTeacherProfile } from "../shared/botProfiles.ts";
import { conversationId } from "../shared/conversationCloud.ts";

const at = (n: number) => new Date(Date.UTC(2026, 9, 16, 0, 0, n)).toISOString();
const message = (n: number, extra: Partial<TeammateMessage> = {}): TeammateMessage => n % 2
  ? { id: `msg-${n}`, role: "assistant", speaker: "mate-0000a001", text: `reply ${n}`, at: at(n), ...extra }
  : { id: `msg-${n}`, role: "user", text: `question ${n}`, at: at(n), ...extra };
const H = "0123456789abcdef".repeat(4);

test("tm: ids name the roster, a head or a segment, and are valid conversation ids", () => {
  assert.deepEqual(parseTeammatesCloudId("tm:roster"), { kind: "roster" });
  assert.deepEqual(parseTeammatesCloudId(teammatesHeadId("mates-abc")), { kind: "head", sessionId: "mates-abc" });
  assert.deepEqual(parseTeammatesCloudId(teammatesSegmentId("mates-abc", 12)), { kind: "segment", sessionId: "mates-abc", segment: 12 });
  for (const bad of ["mates-abc", "tm:", "tm:a:b:c", "tm:x:01", "tm:x:-1", "tm::1", "tm:/x"]) assert.equal(parseTeammatesCloudId(bad), null, bad);
  assert.equal(conversationId(teammatesSegmentId("mates-abc", 3)), "tm:mates-abc:3");
});

test("discussions are cut into segments of 200; the head records epoch, start and size", () => {
  const messages = Array.from({ length: 401 }, (_, n) => message(n));
  const segments = teammatesSegments(messages);
  assert.deepEqual(segments.map(segment => segment.length), [TEAMMATES_SEGMENT, TEAMMATES_SEGMENT, 1]);
  assert.deepEqual(teammatesSegments([]), []);
  const room = { ...emptyClassroom(at(0)), calls: 7, messages };
  const head = teammatesHead("mates-abc", room);
  assert.deepEqual([head.segments, head.messageCount, head.calls, head.epoch, head.startedAt], [3, 401, 7, room.epoch, room.startedAt]);
  validateTeammatesDocument(teammatesHeadId("mates-abc"), head);
  assert.throws(() => validateTeammatesDocument(teammatesHeadId("mates-abc"), { ...head, segments: 2 }), /invalid_teammates_document/);
  assert.throws(() => validateTeammatesDocument(teammatesHeadId("mates-other"), head), /invalid_teammates_document/, "The id and the document agree");
});

test("segments carry only valid messages and pictures that belong to them; text mode carries no pictures", () => {
  const segment: TeammatesSegmentDocument = { kind: "teammates-segment", schemaVersion: 1, sessionId: "mates-abc", epoch: "e1", segment: 0, imageMode: "full",
    messages: [message(0, { images: 2 }), message(1)], assets: [{ messageId: "msg-0", slot: 1, hash: H, type: "image/jpeg", size: 100 }] };
  validateTeammatesDocument("tm:mates-abc:0", segment);
  const bad: unknown[] = [
    { ...segment, assets: [{ messageId: "msg-0", slot: 2, hash: H, type: "image/jpeg", size: 100 }] },
    { ...segment, assets: [{ messageId: "msg-1", slot: 0, hash: H, type: "image/jpeg", size: 100 }] },
    { ...segment, assets: [{ messageId: "msg-0", slot: 0, hash: H, type: "image/gif", size: 100 }] },
    { ...segment, assets: [...segment.assets, ...segment.assets] },
    { ...segment, imageMode: "text" },
    { ...segment, messages: [] },
    { ...segment, messages: [{ ...message(0), secret: "x" }] },
    { ...segment, pending: {} },
    { ...segment, segment: 1 },
  ];
  for (const document of bad) assert.throws(() => validateTeammatesDocument("tm:mates-abc:0", document), /invalid_teammates_document/);
  assert.throws(() => validateTeammatesDocument("tm:mates-abc:0", { ...segment, messages: Array.from({ length: TEAMMATES_SEGMENT + 1 }, (_, n) => message(n)), assets: [] }), /invalid_teammates_document/);
});

test("the roster document carries the roster and the teacher with their times", () => {
  const roster = addRosterMember(emptyRoster(), "Mia", "top");
  const document = { kind: "teammates-roster", schemaVersion: 1, roster: { ...roster, updatedAt: at(5) }, rosterUpdatedAt: at(5), teacher: defaultTeacherProfile("en"), teacherUpdatedAt: null };
  validateTeammatesDocument("tm:roster", document);
  assert.throws(() => validateTeammatesDocument("tm:roster", { ...document, roster: { version: 1, members: [{ id: "lin" }] } }), /invalid_teammates_document/);
  assert.throws(() => validateTeammatesDocument("tm:mates-abc", document), /invalid_teammates_document/);
  assert.ok(validTeammateRoster({ ...roster, updatedAt: at(1) }));
  assert.equal(validTeammateRoster({ ...roster, updatedAt: "yesterday" }), false);
  assert.deepEqual([newerSide(at(1), at(2)), newerSide(at(2), at(1)), newerSide(null, at(1)), newerSide(at(1), at(1))], ["remote", "local", "remote", "same"]);
});

test("merging: same epoch takes the union in time order; a newer epoch replaces; an older one is ignored", () => {
  const local = { ...emptyClassroom(), startedAt: at(0), calls: 2, messages: [message(0), message(1)] };
  const head = { ...teammatesHead("mates-abc", local), calls: 4 };
  const merged = mergeTeammatesRoom(local, head, [message(2), message(1), message(3)])!;
  assert.deepEqual(merged.messages.map(item => item.id), ["msg-0", "msg-1", "msg-2", "msg-3"]);
  assert.equal(merged.calls, 4); assert.equal(merged.revision, local.revision + 1);
  assert.ok(validClassroom(merged));
  assert.equal(mergeTeammatesRoom(merged, { ...head, calls: 4 }, [message(3)]), null, "Nothing new: no write");
  const reset = { ...head, epoch: "fresh", startedAt: at(100), calls: 0, segments: 0, messageCount: 0 };
  const replaced = mergeTeammatesRoom(local, reset, [])!;
  assert.deepEqual([replaced.epoch, replaced.messages.length, replaced.startedAt], ["fresh", 0, at(100)], "A new conversation made elsewhere arrives");
  assert.equal(mergeTeammatesRoom({ ...local, startedAt: at(200) }, reset, []), null, "An older epoch does not replace a newer one");
  const fresh = emptyClassroom();
  assert.equal(fresh.startedAt, undefined, "A room merely opened has no start of its own");
  assert.equal(mergeTeammatesRoom(fresh, { ...head, startedAt: null }, [message(0)])!.epoch, head.epoch, "…so it adopts the cloud's conversation, even an old one");
  assert.equal(mergeTeammatesRoom({ ...fresh, startedAt: at(300) }, { ...head, startedAt: null }, [message(0)]), null, "A deliberate new conversation is kept");
  const { startedAt: _old, ...legacy } = local;
  assert.equal(mergeTeammatesRoom(legacy, reset, [])!.epoch, "fresh", "Records from before startedAt count as oldest");
  const created = mergeTeammatesRoom(null, head, [message(1), message(0)])!;
  assert.deepEqual(created.messages.map(item => item.id), ["msg-0", "msg-1"]);
  assert.ok(validClassroom(created));
  const pending = { ...local, pending: { actorId: "a", speaker: "mate-0000a001" as const, userMessageId: "msg-1", replyMessageId: "msg-9", generationKey: "k", input: "{}", at: at(9) } };
  assert.equal(mergeTeammatesRoom(pending, head, [message(9)])?.messages.some(item => item.id === "msg-9") ?? false, false, "A reply this device is still waiting for is not duplicated");
});
