/** Teammate conversations and the roster in the conversation cloud (P4 store, `tm:` ids, docs/TEAMMATE_CLOUD_PLAN.md).
 * They never use the schema-1 conversation format: old clients and the ordinary list never see them.
 *   tm:roster              the roster (teammates, groups, memories) and the teacher's persona
 *   tm:<session>           a discussion's head: epoch, start time, segment count
 *   tm:<session>:<n>       messages n*SEGMENT.. of that epoch, with their picture assets
 * A pending reply never goes on the wire. */
import { validTeacher, type TeacherBotProfile } from "./botProfiles.ts";
import { MAX_CONVERSATION_BYTES, MAX_CONVERSATION_IMAGE_BYTES, hashPattern, stableJson } from "./conversationCloud.ts";
import { validMateLooks, type MateLooks } from "./mateLook.ts";
import { validTeammateRoster, type TeammateRoster } from "./teammateRoster.ts";
import { validClassroom, type TeammateClassroom, type TeammateMessage } from "./teammates.ts";

export const TEAMMATES_CLOUD_PREFIX = "tm:";
export const TEAMMATES_ROSTER_ID = "tm:roster";
export const TEAMMATES_LOOKS_ID = "tm:looks";
/** Messages per segment: an answer is at most 6000 characters, so a segment stays far below the 4 MB document cap. */
export const TEAMMATES_SEGMENT = 200;
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/;
export const TEAMMATES_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

export type TeammatesAsset = { messageId: string; slot: number; hash: string; type: string; size: number };
export type TeammatesRosterDocument = {
  kind: "teammates-roster"; schemaVersion: 1;
  roster: TeammateRoster; rosterUpdatedAt: string | null; teacher: TeacherBotProfile | null; teacherUpdatedAt: string | null;
};
/** The looks the learner picked for their teammates. A document of its own, never part of the roster: older apps read `tm:roster`
 * strictly and would reject a roster with an unknown field, but they skip a `tm:` row they have no conversation for. */
export type TeammatesLooksDocument = { kind: "teammates-looks"; schemaVersion: 1; looks: MateLooks; looksUpdatedAt: string | null };
export type TeammatesHeadDocument = {
  kind: "teammates-head"; schemaVersion: 1; sessionId: string; epoch: string; startedAt: string | null; calls: number; segments: number; messageCount: number;
};
export type TeammatesSegmentDocument = {
  kind: "teammates-segment"; schemaVersion: 1; sessionId: string; epoch: string; segment: number; imageMode: "text" | "full";
  messages: TeammateMessage[]; assets: TeammatesAsset[];
};
export type TeammatesDocument = TeammatesRosterDocument | TeammatesLooksDocument | TeammatesHeadDocument | TeammatesSegmentDocument;

export const isTeammatesCloudId = (id: unknown): id is string => typeof id === "string" && id.startsWith(TEAMMATES_CLOUD_PREFIX);
export const teammatesHeadId = (sessionId: string) => `${TEAMMATES_CLOUD_PREFIX}${sessionId}`;
export const teammatesSegmentId = (sessionId: string, segment: number) => `${TEAMMATES_CLOUD_PREFIX}${sessionId}:${segment}`;

/** What a `tm:` id names: the roster, a head, or a segment. */
export function parseTeammatesCloudId(id: unknown): { kind: "roster" } | { kind: "looks" } | { kind: "head"; sessionId: string } | { kind: "segment"; sessionId: string; segment: number } | null {
  if (id === TEAMMATES_ROSTER_ID) return { kind: "roster" };
  if (id === TEAMMATES_LOOKS_ID) return { kind: "looks" };
  if (!isTeammatesCloudId(id)) return null;
  const [sessionId, segment, ...rest] = id.slice(TEAMMATES_CLOUD_PREFIX.length).split(":");
  if (rest.length || !SESSION_ID.test(sessionId)) return null;
  if (segment === undefined) return { kind: "head", sessionId };
  return /^(0|[1-9][0-9]{0,5})$/.test(segment) ? { kind: "segment", sessionId, segment: Number(segment) } : null;
}

const object = (v: unknown): v is Record<string, any> => Boolean(v && typeof v === "object" && !Array.isArray(v));
const exact = (v: Record<string, unknown>, keys: readonly string[]) => Object.keys(v).length === keys.length && keys.every(key => Object.hasOwn(v, key));
const time = (v: unknown) => v === null || typeof v === "string" && Number.isFinite(Date.parse(v));
const count = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0;

/** Throws unless `document` is exactly the kind of teammates document its id names. */
export function validateTeammatesDocument(id: string, document: unknown): asserts document is TeammatesDocument {
  const target = parseTeammatesCloudId(id);
  if (!target || !object(document) || document.schemaVersion !== 1) throw new Error("invalid_teammates_document");
  if (new TextEncoder().encode(stableJson(document)).length > MAX_CONVERSATION_BYTES) throw new Error("conversation_too_large");
  if (target.kind === "roster") {
    if (document.kind !== "teammates-roster" || !exact(document, ["kind", "schemaVersion", "roster", "rosterUpdatedAt", "teacher", "teacherUpdatedAt"])
      || !validTeammateRoster(document.roster) || !time(document.rosterUpdatedAt) || !(document.teacher === null || validTeacher(document.teacher))
      || !time(document.teacherUpdatedAt)) throw new Error("invalid_teammates_document");
    return;
  }
  if (target.kind === "looks") {
    if (document.kind !== "teammates-looks" || !exact(document, ["kind", "schemaVersion", "looks", "looksUpdatedAt"])
      || !validMateLooks(document.looks) || !time(document.looksUpdatedAt)) throw new Error("invalid_teammates_document");
    return;
  }
  if (document.sessionId !== target.sessionId || typeof document.epoch !== "string" || !/^[A-Za-z0-9._:-]{1,200}$/.test(document.epoch)) throw new Error("invalid_teammates_document");
  if (target.kind === "head") {
    if (document.kind !== "teammates-head" || !exact(document, ["kind", "schemaVersion", "sessionId", "epoch", "startedAt", "calls", "segments", "messageCount"])
      || !time(document.startedAt) || !count(document.calls) || !count(document.segments) || !count(document.messageCount)
      || document.segments !== Math.ceil(document.messageCount / TEAMMATES_SEGMENT)) throw new Error("invalid_teammates_document");
    return;
  }
  if (document.kind !== "teammates-segment" || !exact(document, ["kind", "schemaVersion", "sessionId", "epoch", "segment", "imageMode", "messages", "assets"])
    || document.segment !== target.segment || !["text", "full"].includes(document.imageMode)
    || !Array.isArray(document.messages) || !document.messages.length || document.messages.length > TEAMMATES_SEGMENT
    || !validClassroom({ version: 1, epoch: document.epoch, revision: 0, calls: 0, messages: document.messages })
    || !Array.isArray(document.assets) || document.imageMode === "text" && document.assets.length) throw new Error("invalid_teammates_document");
  const slots = new Set<string>();
  for (const asset of document.assets) {
    const message = object(asset) ? document.messages.find((item: TeammateMessage) => item.id === asset.messageId) : undefined;
    const key = `${asset?.messageId}:${asset?.slot}`;
    if (!message || !exact(asset, ["messageId", "slot", "hash", "type", "size"]) || !Number.isSafeInteger(asset.slot) || asset.slot < 0
      || asset.slot >= (message.images || 0) || slots.has(key) || !hashPattern.test(asset.hash) || !TEAMMATES_IMAGE_TYPES.includes(asset.type)
      || !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > MAX_CONVERSATION_IMAGE_BYTES) throw new Error("invalid_teammates_document");
    slots.add(key);
  }
}

/** The settled messages of a discussion cut into segments (a pending reply is not part of it). */
export function teammatesSegments(messages: readonly TeammateMessage[]): TeammateMessage[][] {
  const segments: TeammateMessage[][] = [];
  for (let at = 0; at < messages.length; at += TEAMMATES_SEGMENT) segments.push(messages.slice(at, at + TEAMMATES_SEGMENT));
  return segments;
}

export function teammatesHead(sessionId: string, room: TeammateClassroom): TeammatesHeadDocument {
  return { kind: "teammates-head", schemaVersion: 1, sessionId, epoch: room.epoch, startedAt: room.startedAt || null, calls: room.calls,
    segments: Math.ceil(room.messages.length / TEAMMATES_SEGMENT), messageCount: room.messages.length };
}

const order = (a: TeammateMessage, b: TeammateMessage) => a.at === b.at ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.at < b.at ? -1 : 1;
/** Which side's epoch stands: the newer start (a "new conversation" made elsewhere reaches every device); ties keep local. */
export const remoteEpochWins = (local: TeammateClassroom, remote: Pick<TeammatesHeadDocument, "startedAt">) =>
  (remote.startedAt || "") > (local.startedAt || "")
  // A room only opened on this device (no start of its own, nothing said yet) adopts the cloud's conversation.
  || (remote.startedAt || "") === (local.startedAt || "") && !local.messages.length && !local.pending;

/** Merges what the cloud holds into the local discussion. Messages only ever get added within an epoch, so the union
 * by id is safe. A local pending reply stays when its epoch stands. Returns null when nothing changes. */
export function mergeTeammatesRoom(local: TeammateClassroom | null, head: TeammatesHeadDocument, messages: readonly TeammateMessage[]): TeammateClassroom | null {
  if (!local || local.epoch !== head.epoch && remoteEpochWins(local, head)) {
    return { version: 1, epoch: head.epoch, revision: (local?.revision || 0) + 1, calls: head.calls, messages: [...messages].sort(order),
      ...(head.startedAt ? { startedAt: head.startedAt } : {}) };
  }
  if (local.epoch !== head.epoch) return null;
  const known = new Set(local.messages.map(message => message.id));
  const added = messages.filter(message => !known.has(message.id) && message.id !== local.pending?.replyMessageId);
  if (!added.length && head.calls <= local.calls) return null;
  return { ...local, revision: local.revision + 1, calls: Math.max(local.calls, head.calls), messages: [...local.messages, ...added].sort(order) };
}

/** The roster and the teacher each keep whichever side changed last; a missing time counts as oldest. */
export const newerSide = (local: string | null | undefined, remote: string | null | undefined): "local" | "remote" | "same" =>
  (remote || "") > (local || "") ? "remote" : (remote || "") < (local || "") ? "local" : "same";
