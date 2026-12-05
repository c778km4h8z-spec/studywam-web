import { contentHash, conversationOperationId, stableJson } from "../../shared/conversationCloud.ts";
import {
  TEAMMATES_IMAGE_TYPES, TEAMMATES_LOOKS_ID, TEAMMATES_ROSTER_ID, mergeTeammatesRoom, newerSide, parseTeammatesCloudId, teammatesHead, teammatesHeadId,
  teammatesSegmentId, teammatesSegments, validateTeammatesDocument, type TeammatesAsset, type TeammatesHeadDocument,
  type TeammatesLooksDocument, type TeammatesRosterDocument, type TeammatesSegmentDocument,
} from "../../shared/teammatesCloud.ts";
import type { TeammateClassroom, TeammateMessage } from "../../shared/teammates.ts";
import type { TeammateRoster } from "../../shared/teammateRoster.ts";
import { cleanMateLooks, type MateLooks } from "../../shared/mateLook.ts";
import type { TeacherBotProfile } from "../../shared/botProfiles.ts";
import type { TeammateImage } from "../teammates/teammateImages.ts";

/** What the sync needs from the device and the server; injected so two simulated devices can share one server in tests. */
export type TeammatesSyncDependencies = {
  ownerId: string; writable: boolean; images: boolean; signal: AbortSignal;
  request: (body: Record<string, unknown>) => Promise<any>;
  upload: (hash: string, blob: Blob) => Promise<void>;
  download: (hash: string) => Promise<Blob>;
  /** Per cloud id: the revision last seen and the hashes last stored (`local` = messages only, to skip unchanged segments). */
  baseline: (id: string, value?: TeammatesBaseline) => Promise<TeammatesBaseline>;
  rosterLocal: () => { roster: TeammateRoster; damaged?: boolean; teacher: TeacherBotProfile | null; teacherUpdatedAt: string | null };
  applyRoster: (roster: TeammateRoster | null, teacher: { profile: TeacherBotProfile; updatedAt: string | null } | null) => Promise<void>;
  /** The picked looks and when they last changed here (optional: a device without them just does not sync looks). */
  looksLocal?: () => { looks: MateLooks; updatedAt: string | null };
  applyLooks?: (looks: MateLooks, updatedAt: string | null) => Promise<void>;
  /** Every local discussion that may sync: teammate-page conversations of current targets and discussions on study sessions. */
  listRooms: () => Promise<{ sessionId: string; room: TeammateClassroom }[]>;
  /** null when the session is not on this device (a study session not restored yet, or a removed teammate's chat). */
  readRoom: (sessionId: string) => Promise<{ room: TeammateClassroom | null } | null>;
  writeRoom: (sessionId: string, expected: TeammateClassroom | null, next: TeammateClassroom) => Promise<void>;
  readImages: (sessionId: string, messageId: string) => Promise<TeammateImage[]>;
  saveImages: (sessionId: string, messageId: string, images: TeammateImage[]) => Promise<void>;
};
/** assets: the pictures the cloud copy references, kept so a device that cannot upload pictures never drops them. */
export type TeammatesBaseline = { revision?: number; hash?: string; local?: string; assets?: TeammatesAsset[]; retryImages?: boolean };
type Row = { conversation_id: string; revision: number; content_hash: string };

async function put(d: TeammatesSyncDependencies, id: string, document: unknown, expectedRevision: number): Promise<{ revision: number; hash: string } | null> {
  const hash = await contentHash(stableJson(document));
  try {
    const receipt = await d.request({ action: "teammates_put", conversationId: id, document, expectedRevision,
      operationId: await conversationOperationId(id, expectedRevision, hash) });
    return { revision: receipt.revision, hash };
  } catch (error: any) {
    if (error?.status === 409) return null; // Another device wrote first: the next pull merges, then this side writes again.
    throw error;
  }
}

async function remoteRows(d: TeammatesSyncDependencies): Promise<Map<string, Row>> {
  const rows = new Map<string, Row>();
  for (let offset: number | null = 0; offset !== null;) {
    const page = await d.request({ action: "teammates_list", offset });
    for (const row of page.rows as Row[]) rows.set(row.conversation_id, row);
    offset = page.nextOffset;
  }
  return rows;
}

async function syncRoster(d: TeammatesSyncDependencies, row: Row | undefined) {
  const seen = await d.baseline(TEAMMATES_ROSTER_ID);
  if (row && row.revision !== seen.revision) {
    const { document } = await d.request({ action: "teammates_get", conversationId: TEAMMATES_ROSTER_ID });
    validateTeammatesDocument(TEAMMATES_ROSTER_ID, document);
    const remote = document as TeammatesRosterDocument, local = d.rosterLocal();
    const rosterWins = newerSide(local.roster.updatedAt, remote.rosterUpdatedAt) === "remote";
    const teacherWins = remote.teacher && newerSide(local.teacherUpdatedAt, remote.teacherUpdatedAt) === "remote";
    if (rosterWins || teacherWins) await d.applyRoster(rosterWins ? remote.roster : null, teacherWins ? { profile: remote.teacher!, updatedAt: remote.teacherUpdatedAt } : null);
    await d.baseline(TEAMMATES_ROSTER_ID, { ...seen, revision: row.revision, hash: row.content_hash });
  }
  if (!d.writable) return;
  const local = d.rosterLocal();
  // A damaged local roster is never uploaded over the cloud copy (see readRosterState).
  if (local.damaged) return;
  const document: TeammatesRosterDocument = { kind: "teammates-roster", schemaVersion: 1, roster: local.roster, rosterUpdatedAt: local.roster.updatedAt || null,
    teacher: local.teacher, teacherUpdatedAt: local.teacher ? local.teacherUpdatedAt : null };
  const hash = await contentHash(stableJson(document)), current = await d.baseline(TEAMMATES_ROSTER_ID);
  if (hash === current.hash) return;
  const stored = await put(d, TEAMMATES_ROSTER_ID, document, current.revision || 0);
  if (stored) await d.baseline(TEAMMATES_ROSTER_ID, { revision: stored.revision, hash: stored.hash });
}

/** The picked looks: same newer-side-wins rule as the roster, in their own document so the roster stays readable by older apps.
 * Only looks of current teammates are kept, on both sides. A device without the looks hooks skips this. */
async function syncLooks(d: TeammatesSyncDependencies, row: Row | undefined) {
  if (!d.looksLocal || !d.applyLooks) return;
  const memberIds = () => d.rosterLocal().roster.members.map(member => member.id);
  const seen = await d.baseline(TEAMMATES_LOOKS_ID);
  if (row && row.revision !== seen.revision) {
    const { document } = await d.request({ action: "teammates_get", conversationId: TEAMMATES_LOOKS_ID });
    validateTeammatesDocument(TEAMMATES_LOOKS_ID, document);
    const remote = document as TeammatesLooksDocument;
    if (newerSide(d.looksLocal().updatedAt, remote.looksUpdatedAt) === "remote") await d.applyLooks(cleanMateLooks(remote.looks, memberIds()), remote.looksUpdatedAt);
    await d.baseline(TEAMMATES_LOOKS_ID, { ...seen, revision: row.revision, hash: row.content_hash });
  }
  if (!d.writable) return;
  const local = d.looksLocal();
  // Nothing picked here and nothing in the cloud: no document is needed.
  if (!row && !Object.keys(local.looks).length) return;
  const document: TeammatesLooksDocument = { kind: "teammates-looks", schemaVersion: 1, looks: cleanMateLooks(local.looks, memberIds()), looksUpdatedAt: local.updatedAt };
  const hash = await contentHash(stableJson(document)), current = await d.baseline(TEAMMATES_LOOKS_ID);
  if (hash === current.hash) return;
  const stored = await put(d, TEAMMATES_LOOKS_ID, document, current.revision || 0);
  if (stored) await d.baseline(TEAMMATES_LOOKS_ID, { revision: stored.revision, hash: stored.hash });
}

async function getDocument<T>(d: TeammatesSyncDependencies, id: string): Promise<T> {
  const { document } = await d.request({ action: "teammates_get", conversationId: id });
  validateTeammatesDocument(id, document);
  return document as T;
}

/** Pulls one discussion: the head, then only the segments that changed since last seen, merged into the local copy. */
async function pullRoom(d: TeammatesSyncDependencies, sessionId: string, rows: Map<string, Row>) {
  const headId = teammatesHeadId(sessionId), headRow = rows.get(headId)!;
  const seen = await d.baseline(headId);
  if (headRow.revision === seen.revision && !seen.retryImages) return;
  const local = await d.readRoom(sessionId);
  if (!local) return; // Not on this device (yet): try again on a later round.
  const head = await getDocument<TeammatesHeadDocument>(d, headId);
  const newEpoch = local.room?.epoch !== head.epoch;
  const messages: TeammateMessage[] = [], assets: TeammatesAsset[] = [];
  const segmentSeen: [string, TeammatesBaseline][] = [];
  for (let n = 0; n < head.segments; n++) {
    const id = teammatesSegmentId(sessionId, n), row = rows.get(id);
    if (!row) return; // The head was written after its segments; a missing one means another device is mid-write.
    const before = await d.baseline(id);
    if (!newEpoch && !seen.retryImages && before.revision === row.revision) continue;
    const segment = await getDocument<TeammatesSegmentDocument>(d, id);
    if (segment.epoch !== head.epoch) return;
    messages.push(...segment.messages); assets.push(...segment.assets);
    segmentSeen.push([id, { ...before, revision: row.revision, hash: row.content_hash, assets: segment.assets }]);
  }
  let missingImages = false;
  const merged = mergeTeammatesRoom(local.room, head, messages);
  if (merged) await d.writeRoom(sessionId, local.room, merged);
  // Pictures of messages this device does not have yet (Pro and above store them).
  for (const message of messages) {
    const own = assets.filter(asset => asset.messageId === message.id).sort((a, b) => a.slot - b.slot);
    if (!own.length || (await d.readImages(sessionId, message.id)).length) continue;
    const images: TeammateImage[] = [];
    try {
      for (const asset of own) {
        const blob = await d.download(asset.hash);
        if (await contentHash(new Uint8Array(await blob.arrayBuffer())) !== asset.hash) throw new Error("teammates_image_mismatch");
        images.push({ blob, mediaType: asset.type });
      }
      await d.saveImages(sessionId, message.id, images);
    } catch {
      // One picture that cannot be fetched or verified skips this message's pictures only; a later round retries.
      missingImages = true;
    }
  }
  for (const [id, value] of segmentSeen) await d.baseline(id, value);
  await d.baseline(headId, { ...seen, revision: headRow.revision, hash: headRow.content_hash, retryImages: missingImages || undefined });
}

/** Pushes one discussion: segments whose messages changed (with their pictures on Pro and above), then the head. */
async function pushRoom(d: TeammatesSyncDependencies, sessionId: string, room: TeammateClassroom, rows: Map<string, Row>) {
  // Only push over a cloud copy this device has already pulled and merged: a room just opened here never replaces history.
  const remoteHead = rows.get(teammatesHeadId(sessionId));
  if (remoteHead && (await d.baseline(teammatesHeadId(sessionId))).revision !== remoteHead.revision) return;
  const segments = teammatesSegments(room.messages);
  let complete = true;
  for (let n = 0; n < segments.length; n++) {
    const id = teammatesSegmentId(sessionId, n), seen = await d.baseline(id);
    const local = await contentHash(stableJson({ epoch: room.epoch, images: d.images, messages: segments[n] }));
    if (local === seen.local) continue;
    // Pictures the cloud already references stay referenced (P4 rule: never drop stored pictures).
    const assets: TeammatesAsset[] = (seen.assets || []).filter(asset => segments[n].some(message => message.id === asset.messageId));
    if (d.images) for (const message of segments[n]) {
      if (!message.images || assets.some(asset => asset.messageId === message.id)) continue;
      const images = await d.readImages(sessionId, message.id);
      for (const [slot, image] of images.slice(0, message.images).entries()) {
        if (!TEAMMATES_IMAGE_TYPES.includes(image.mediaType as typeof TEAMMATES_IMAGE_TYPES[number])) continue;
        const hash = await contentHash(new Uint8Array(await image.blob.arrayBuffer()));
        const uploaded = await d.baseline(`asset:${hash}`);
        if (!uploaded.hash) { await d.upload(hash, new Blob([image.blob], { type: image.mediaType })); await d.baseline(`asset:${hash}`, { hash }); }
        assets.push({ messageId: message.id, slot, hash, type: image.mediaType, size: image.blob.size });
      }
    }
    const document: TeammatesSegmentDocument = { kind: "teammates-segment", schemaVersion: 1, sessionId, epoch: room.epoch, segment: n,
      imageMode: assets.length ? "full" : "text", messages: segments[n], assets };
    const hash = await contentHash(stableJson(document));
    if (hash === seen.hash) { await d.baseline(id, { ...seen, local }); continue; } // The cloud already holds exactly this.
    const stored = await put(d, id, document, seen.revision || 0);
    if (!stored) { complete = false; continue; }
    await d.baseline(id, { revision: stored.revision, hash: stored.hash, local, assets });
  }
  if (!complete) return;
  const headId = teammatesHeadId(sessionId), head = teammatesHead(sessionId, room), seen = await d.baseline(headId);
  const hash = await contentHash(stableJson(head));
  if (hash === seen.hash) return;
  const stored = await put(d, headId, head, seen.revision || 0);
  if (stored) await d.baseline(headId, { revision: stored.revision, hash: stored.hash });
}

/** One full round: roster first (it decides which conversations exist), then pull every changed discussion, then push. */
export async function syncTeammates(d: TeammatesSyncDependencies): Promise<{ id: string; error: unknown }[]> {
  const errors: { id: string; error: unknown }[] = [];
  const rows = await remoteRows(d);
  try { await syncRoster(d, rows.get(TEAMMATES_ROSTER_ID)); } catch (error) { errors.push({ id: TEAMMATES_ROSTER_ID, error }); }
  try { await syncLooks(d, rows.get(TEAMMATES_LOOKS_ID)); } catch (error) { errors.push({ id: TEAMMATES_LOOKS_ID, error }); }
  for (const id of rows.keys()) {
    const target = parseTeammatesCloudId(id);
    if (target?.kind !== "head") continue;
    try { d.signal.throwIfAborted(); await pullRoom(d, target.sessionId, rows); } catch (error) { if (d.signal.aborted) throw error; errors.push({ id, error }); }
  }
  if (!d.writable) return errors;
  for (const { sessionId, room } of await d.listRooms()) {
    try { d.signal.throwIfAborted(); await pushRoom(d, sessionId, room, rows); } catch (error) { if (d.signal.aborted) throw error; errors.push({ id: teammatesHeadId(sessionId), error }); }
  }
  return errors;
}
