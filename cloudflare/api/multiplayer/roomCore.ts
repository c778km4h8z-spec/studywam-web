import { ROOM_AI_TURNS_PER_HOUR, ROOM_AI_TURNS_FOR_OTHERS_PER_HOUR, type RoomOwnerCap } from "../../../shared/multiplayerCaps.ts";
export { ROOM_AI_TURNS_PER_HOUR, ROOM_AI_TURNS_FOR_OTHERS_PER_HOUR } from "../../../shared/multiplayerCaps.ts";
import { MULTIPLAYER_BACKFILL_PAGE, MULTIPLAYER_RATE, MULTIPLAYER_ROOM_MESSAGES_MAX, MULTIPLAYER_TEXT_MAX, messageText, parseClientFrame,
  type RoomImage, type RoomMemory, type RoomMessage, type ServerFrame } from "../../../shared/multiplayerProtocol.ts";
import { roomImageKey, roomImagePrefix, type RoomImagePorts } from "./roomImages.ts";
import { aiOwner, finishRoomTurn, planRoomRound, roomTaskBody, roomTurnInput, roundDone, type RoomCast } from "../../../shared/multiplayerRound.ts";
import { readReply, type ReplyResponse } from "../../../shared/teammateRoundSteps.ts";
import { endTurn, recordPass, type RoundState } from "../../../shared/teammateRound.ts";
import { validRoomAiNotification, type RoomAiNotification, type RoomAiNotificationTarget } from "./roomAiNotification.ts";
import { isTransientStudyTaskError } from "../teammates/studyTaskTransient.ts";

/** One multiplayer room's live side (docs/MULTIPLAYER_PLAN.md, batches 3–4), independent of the platform: it numbers and
 * stores the messages, sends each new one to everyone connected, sends what a reconnecting browser missed, keeps who is
 * online, and runs the AI turns after a learner's message (one turn per alarm, each on its owner's account). The
 * Durable Object (roomObject.ts) gives it storage, sockets and the reply tasks; membership is decided by Supabase and
 * arrives here as one-time tickets (with the room's cast) and evictions. */

export type RoomIdentity = { userId: string; nickname: string; role: "host" | "member" };
export type RoomStorage = {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<unknown>;
  list<T>(options: { prefix: string; startAfter?: string; limit?: number }): Promise<Map<string, T>>;
  deleteAll(): Promise<void>;
  /** The object wakes up at this time (Durable Object alarms; one alarm at a time). */
  setAlarm?(at: number): Promise<void>;
};
/** connection is the stable platform socket behind wrappers recreated after hibernation. */
export type RoomSocket = { connection?: object; identity: RoomIdentity; send(text: string): void; close(code: number, reason: string): void };
/** Reply tasks on an owner's account: the same submit and status as the browser's turns. */
export type RoomAiPorts = {
  submit(ownerId: string, body: Record<string, unknown>, notification?: RoomAiNotificationTarget): Promise<{ status?: string }>;
  waitFor(ownerId: string, jobId: string, notification?: RoomAiNotificationTarget): Promise<ReplyResponse | null>;
};
type Meta = { roomId: string; status: "open" | "closed"; seq: number; touchedAt: number; expiresAt?: number;
  aiHour?: { start: number; turns: number; forOthers?: Record<string, number>; notifiedOwners?: string[] } };
type Trigger = { seq: number; userId: string; text: string; images?: RoomImage[] };
/** `noImages`: the owner's account refused the pictures (its plan), so the turn is asked again without them. */
type RoomTurn = { speaker: string; ownerId: string; jobId: string; upto: number; noImages?: boolean;
  capability?: string; submitted?: boolean; submissionConfirmed?: boolean; recoveryChecks?: number; nextCheckAt?: number;
  notificationVersion?: string; notificationPending?: boolean; deliveryChecks?: number };
type RoomRound = { trigger: Trigger; state: RoundState; turn?: RoomTurn };

/** A ticket is good for this long, once. */
export const ROOM_TICKET_TTL_MS = 60_000;
/** Activity is written to Supabase (for retention) at most this often. */
export const ROOM_TOUCH_INTERVAL_MS = 5 * 60_000;
/** A room's content deletes itself this long after its last use, even if the scheduled expiry never reached it (the
 * longest retention is 90 days after the last activity, so this never comes first). */
export const ROOM_SELF_EXPIRY_MS = 91 * 24 * 60 * 60_000;
/** Another answer of the owner's account still running: the turn tries again after this. */
export const ROOM_AI_BUSY_RETRY_MS = 20_000;
export const ROOM_AI_WAIT_RETRY_MS = 5_000;
/** Eight recovery reads over 13m15s cover the task budget; notifications normally wake the room first. */
export const ROOM_AI_RECOVERY_DELAYS_MS = [5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 240_000, 240_000] as const;
/** Terminal projections get their own bounded delivery budget, independent of task-status recovery. */
export const ROOM_AI_DELIVERY_DELAYS_MS = [1_000, 2_000, 5_000, 10_000] as const;
export const CLOSE_CODES = Object.freeze({ removed: 4003, purged: 4004, ticket: 4001 });

const messageKey = (seq: number) => `msg:${String(seq).padStart(10, "0")}`;
const lateKey = (jobId: string) => `late:${jobId}`;
const quietKey = (userId: string) => `quiet:${userId}`;
const memoryPrefix = (userId: string) => `memory:${userId}:`;
const send = (socket: RoomSocket, frame: ServerFrame) => { try { socket.send(JSON.stringify(frame)); } catch { /* a closing socket */ } };
const failure = (cause: unknown): ReplyResponse => {
  const error = cause as { statusCode?: number; reason?: string };
  return { statusCode: Number(error?.statusCode) >= 400 ? Number(error.statusCode) : 500, body: JSON.stringify({ reason: typeof error?.reason === "string" ? error.reason : "ai_provider_error" }) };
};

export class RoomCore {
  private recent = new Map<string, number[]>();
  private storage: RoomStorage;
  private sockets: () => RoomSocket[];
  private options: { now?: () => number; newId?: () => string; touch?: (roomId: string, at: Date) => Promise<void>;
    indexMessage?: (roomId: string, cast: RoomCast, message: RoomMessage) => Promise<void>;
    /** The private bucket of pictures; without it a room takes no pictures. */ images?: RoomImagePorts };
  constructor(storage: RoomStorage, sockets: () => RoomSocket[], options: RoomCore["options"] = {}) {
    this.storage = storage; this.sockets = sockets; this.options = options;
  }
  private now() { return (this.options.now || Date.now)(); }
  private id() { return (this.options.newId || (() => crypto.randomUUID()))(); }
  private async meta(): Promise<Meta | undefined> { return this.storage.get<Meta>("meta"); }
  /** The next wake-up: now when AI work waits, otherwise the self-expiry. */
  private async idle(meta: Meta | undefined): Promise<void> {
    const round = await this.storage.get<RoomRound>("round");
    const wake: number[] = [];
    if (meta?.expiresAt) wake.push(meta.expiresAt);
    if (round) wake.push(round.turn?.notificationPending ? this.now() : round.turn?.nextCheckAt ?? this.now());
    // A pending trigger can only start after the current turn has released the room.
    if (!round?.turn && await this.storage.get("pending")) wake.push(this.now());
    for (const saved of (await this.storage.list<RoomRound>({ prefix: "late:" })).values()) {
      if (saved.turn?.notificationPending) wake.push(this.now());
      else if (saved.turn?.nextCheckAt !== undefined) wake.push(saved.turn.nextCheckAt);
    }
    if (wake.length) await this.storage.setAlarm?.(Math.min(...wake));
  }

  /** Supabase checked the member; the browser opens its socket with this ticket within a minute. The cast (members and
   * their teammates, the host's teacher) comes along, so the AI turns use the room as it is now. */
  async issueTicket(roomId: string, identity: RoomIdentity, status: "open" | "closed", cast?: RoomCast): Promise<string> {
    if (await this.storage.get("purged")) throw Object.assign(new Error("room_purged"), { reason: "room_purged", statusCode: 410 });
    const meta = await this.meta();
    const next: Meta = { ...meta, roomId, seq: meta?.seq ?? 0, touchedAt: meta?.touchedAt ?? 0, status: meta?.status === "closed" ? "closed" : status,
      expiresAt: this.now() + ROOM_SELF_EXPIRY_MS };
    await this.storage.put("meta", next);
    // Keep historical uploaders when a fresh cast replaces members who left.
    const previousCast = await this.storage.get<RoomCast>("cast");
    for (const member of [...(previousCast?.members || []), ...(cast?.members || [])]) await this.storage.put(`image-uploader:${member.userId}`, true);
    if (cast) await this.storage.put("cast", cast);
    const ticket = this.id().replace(/-/g, "");
    await this.storage.put(`ticket:${ticket}`, { identity, expires: this.now() + ROOM_TICKET_TTL_MS });
    await this.idle(next);
    return ticket;
  }
  /** The Worker already checked membership. Persist the uploader before R2 writes, including uploads never sent in a message.
   * A completion must find that same registration: purge removes it, so a late R2 write can be compensated by the Worker. */
  async imageUpload(roomId: string, userId: string, imageId: string, phase: "begin" | "complete"): Promise<boolean> {
    if (await this.storage.get("purged")) return false;
    const meta = await this.meta(), key = `image-upload:${imageId}`;
    if (meta && (meta.roomId !== roomId || meta.status !== "open")) return false;
    if (phase === "complete") {
      if (!meta || await this.storage.get<string>(key) !== userId) return false;
      await this.storage.delete(key);
      return true;
    }
    const next: Meta = { ...meta, roomId, status: "open", seq: meta?.seq ?? 0, touchedAt: meta?.touchedAt ?? 0,
      expiresAt: this.now() + ROOM_SELF_EXPIRY_MS };
    await this.storage.put("meta", next);
    await this.storage.put(`image-uploader:${userId}`, true);
    await this.storage.put(key, userId);
    await this.idle(next);
    return true;
  }
  /** The identity the ticket was issued for; each ticket works once. */
  async redeemTicket(ticket: string): Promise<RoomIdentity | null> {
    if (await this.storage.get("purged")) return null;
    if (!/^[A-Za-z0-9]{16,64}$/.test(ticket)) return null;
    const stored = await this.storage.get<{ identity: RoomIdentity; expires: number }>(`ticket:${ticket}`);
    if (!stored) return null;
    await this.storage.delete(`ticket:${ticket}`);
    return stored.expires >= this.now() ? stored.identity : null;
  }
  online(): string[] { return [...new Set(this.sockets().map(socket => socket.identity.userId))]; }
  async connected(socket: RoomSocket): Promise<void> {
    const meta = await this.meta();
    send(socket, { type: "welcome", userId: socket.identity.userId, status: meta?.status || "open", latest: meta?.seq ?? 0, online: this.online(), quiet: await this.quiet(), caps: await this.caps() });
    this.broadcast({ type: "presence", online: this.online() });
  }
  /** Who keeps their AIs quiet: owner id to the ids (their teammates; the host's also "teacher"). */
  private async quiet(): Promise<Record<string, string[]>> {
    const stored = await this.storage.list<string[]>({ prefix: "quiet:" });
    return Object.fromEntries([...stored].map(([key, speakers]) => [key.slice("quiet:".length), speakers]));
  }
  disconnected(): void { this.broadcast({ type: "presence", online: this.online() }); }

  /** Numbers and stores one message (a person's or an AI's); null when the room's log is full. */
  private async append(build: (seq: number, at: string) => RoomMessage): Promise<RoomMessage | null> {
    const meta = await this.meta();
    if (!meta || meta.seq >= MULTIPLAYER_ROOM_MESSAGES_MAX) return null;
    const now = this.now(), message = build(meta.seq + 1, new Date(now).toISOString());
    await this.storage.put(messageKey(message.seq), message);
    const touch = this.options.touch && now - meta.touchedAt >= ROOM_TOUCH_INTERVAL_MS;
    await this.storage.put("meta", { ...meta, seq: message.seq, ...(touch ? { touchedAt: now, expiresAt: now + ROOM_SELF_EXPIRY_MS } : {}) });
    this.broadcast({ type: "message", message });
    if (this.options.indexMessage) {
      try {
        const cast = await this.storage.get<RoomCast>("cast");
        if (cast) await this.options.indexMessage(meta.roomId, cast, message);
      } catch { console.error("[multiplayer] history_index_failed"); }
    }
    if (touch) await this.options.touch!(meta.roomId, new Date(now)).catch(() => undefined);
    return message;
  }
  private async messages(): Promise<RoomMessage[]> { return [...(await this.storage.list<RoomMessage>({ prefix: "msg:" })).values()]; }

  async message(socket: RoomSocket, raw: unknown): Promise<void> {
    const frame = parseClientFrame(raw);
    if (!frame) return send(socket, { type: "error", reason: "invalid_frame" });
    if (frame.type === "ping") return send(socket, { type: "pong" });
    if (frame.type === "cap") return this.setCap(socket, frame.perHour);
    if (frame.type === "quiet") return this.setQuiet(socket, frame.speakers);
    if (frame.type === "hello") {
      // A reconnect may have missed both terminal frames; restore the persisted turn state without querying its task.
      const active = (await this.storage.get<RoomRound>("round"))?.turn;
      send(socket, { type: "ai", speaker: active?.speaker ?? null, ...(active ? { ownerId: active.ownerId, turnId: active.jobId } : {}) });
      const meta = await this.meta(), cast = await this.storage.get<RoomCast>("cast");
      if (meta?.status === "open" && !await this.storage.get("purged")) {
        let wake = false;
        for (const [key, saved] of await this.storage.list<RoomRound>({ prefix: "late:" })) {
          if (!saved.turn || saved.turn.notificationPending || !cast?.members.some(member => member.userId === saved.turn!.ownerId)) continue;
          await this.storage.put(key, { ...saved, turn: { ...saved.turn, notificationPending: true, ...(saved.turn.notificationVersion ? { deliveryChecks: 0 } : {}) } }); wake = true;
        }
        if (wake) await this.idle(await this.meta());
      }
      const unresolved = [...(await this.storage.list<RoomRound>({ prefix: "late:" })).values()]
        .flatMap(saved => saved.turn?.ownerId === socket.identity.userId ? [saved.turn.jobId] : []);
      send(socket, { type: "ai_pending_snapshot", turnIds: unresolved });
      await this.backfill(socket, frame.after);
      return this.sendMemory(socket);
    }
    const meta = await this.meta();
    if (!meta || meta.status !== "open") return send(socket, { type: "error", reason: "room_closed", clientId: frame.clientId });
    // The text may be empty when pictures come with it.
    const text = messageText(frame.text) ?? "", ids = frame.images ?? [];
    if (text.length > MULTIPLAYER_TEXT_MAX) return send(socket, { type: "error", reason: "text_too_long", clientId: frame.clientId });
    if (!text && !ids.length || ids.length && !this.options.images) return send(socket, { type: "error", reason: "invalid_frame", clientId: frame.clientId });
    const { userId, nickname } = socket.identity;
    // A message resent after a reconnect (same clientId) is the same message: the sender gets it back, nobody gets it twice.
    const sent = await this.storage.get<number>(`client:${userId}:${frame.clientId}`);
    if (sent !== undefined) {
      const message = await this.storage.get<RoomMessage>(messageKey(sent));
      if (message) send(socket, { type: "message", message });
      return;
    }
    const now = this.now(), times = (this.recent.get(userId) || []).filter(at => now - at < MULTIPLAYER_RATE.windowMs);
    if (times.length >= MULTIPLAYER_RATE.messages) return send(socket, { type: "error", reason: "rate_limited", clientId: frame.clientId });
    this.recent.set(userId, [...times, now]);
    // Each picture must be one this sender uploaded to this room: the key sits under their own prefix.
    const images: RoomImage[] = [];
    for (const id of ids) {
      const stored = await this.options.images!.head(roomImageKey(userId, meta.roomId, id)).catch(() => null);
      if (!stored) return send(socket, { type: "error", reason: "image_missing", clientId: frame.clientId });
      images.push({ id, mediaType: stored.mediaType, uploaderId: userId });
    }
    const message = await this.append((seq, at) => ({ seq, id: `msg-${this.id()}`, at, kind: "human", userId, nickname, text, clientId: frame.clientId,
      ...(frame.quote && frame.quote.seq < seq ? { quote: frame.quote } : {}), ...(images.length ? { images } : {}) }));
    if (!message) return send(socket, { type: "error", reason: "room_log_full", clientId: frame.clientId });
    await this.storage.put(`client:${userId}:${frame.clientId}`, message.seq);
    // The AIs answer it (a round already under way gives way once its current speaker is done).
    await this.storage.put("pending", { seq: message.seq, userId, text, ...(images.length ? { images } : {}) } satisfies Trigger);
    await this.idle(await this.meta());
  }
  /** A member sets which of their own AIs stay quiet (only they speak when @-named); the host may include the teacher. */
  private async setQuiet(socket: RoomSocket, speakers: readonly string[]): Promise<void> {
    const meta = await this.meta(), cast = await this.storage.get<RoomCast>("cast");
    if (!meta || meta.status !== "open") return send(socket, { type: "error", reason: "room_closed" });
    const { userId } = socket.identity, member = cast?.members.find(item => item.userId === userId);
    const own = new Set<string>([...(member?.teammates.map(mate => mate.id) || []), ...(member && cast?.hostId === userId ? ["teacher"] : [])]);
    if (!member || !speakers.every(id => own.has(id))) return send(socket, { type: "error", reason: "invalid_frame" });
    if (speakers.length) await this.storage.put(quietKey(userId), [...speakers]); else await this.storage.delete(quietKey(userId));
    this.broadcast({ type: "quiet", ownerId: userId, speakers: [...speakers] });
  }
  private async caps(): Promise<Record<string, RoomOwnerCap>> {
    const cast = await this.storage.get<RoomCast>("cast");
    const caps: Record<string, RoomOwnerCap> = {};
    for (const member of cast?.members || []) {
      const value = await this.storage.get<RoomOwnerCap>(`cap:${member.userId}`);
      if (value !== undefined) caps[member.userId] = value;
    }
    return caps;
  }
  private async setCap(socket: RoomSocket, perHour: RoomOwnerCap): Promise<void> {
    const meta = await this.meta(), cast = await this.storage.get<RoomCast>("cast");
    if (!meta || meta.status !== "open" || await this.storage.get("purged")) return send(socket, { type: "error", reason: "room_closed" });
    const { userId } = socket.identity;
    if (!this.sockets().some(live => (live.connection || live) === (socket.connection || socket)) || !cast?.members.some(member => member.userId === userId)) return send(socket, { type: "error", reason: "invalid_frame" });
    await this.storage.put(`cap:${userId}`, perHour);
    this.broadcast({ type: "cap", ownerId: userId, perHour });
  }
  /** Everything after `after`, page by page. */
  private async backfill(socket: RoomSocket, after: number): Promise<void> {
    let cursor = messageKey(after);
    for (;;) {
      const page = await this.storage.list<RoomMessage>({ prefix: "msg:", startAfter: cursor, limit: MULTIPLAYER_BACKFILL_PAGE + 1 });
      const messages = [...page.values()].slice(0, MULTIPLAYER_BACKFILL_PAGE), more = page.size > MULTIPLAYER_BACKFILL_PAGE;
      send(socket, { type: "messages", messages, more });
      if (!more) return;
      cursor = messageKey(messages.at(-1)!.seq);
    }
  }
  /** What the person's own AIs noted in this room, to that person only. */
  private async sendMemory(socket: RoomSocket): Promise<void> {
    const items = [...(await this.storage.list<RoomMemory>({ prefix: memoryPrefix(socket.identity.userId), limit: 200 })).values()];
    if (items.length) send(socket, { type: "memory", items });
  }
  private toOwner(userId: string, frame: ServerFrame) { for (const socket of this.sockets()) if (socket.identity.userId === userId) send(socket, frame); }

  /** Namespace-only signal: validate against the persisted turn, then leave all reply reads to its alarm. */
  async taskFinished(notification: RoomAiNotification): Promise<boolean> {
    if (!validRoomAiNotification(notification) || await this.storage.get("purged")) return false;
    const meta = await this.meta();
    const active = await this.storage.get<RoomRound>("round");
    const key = active?.turn?.jobId === notification.taskId ? "round" : lateKey(notification.taskId);
    const round = key === "round" ? active : await this.storage.get<RoomRound>(key);
    const turn = round?.turn, cast = await this.storage.get<RoomCast>("cast");
    if (!meta || meta.status !== "open" || meta.roomId !== notification.roomId || !turn
      || turn.jobId !== notification.taskId || turn.ownerId !== notification.ownerId || turn.capability !== notification.capability
      || !cast?.members.some(member => member.userId === turn.ownerId)) return false;
    if (turn.notificationVersion) return true;
    await this.storage.put(key, { ...round, turn: { ...turn, notificationVersion: notification.version, notificationPending: true, deliveryChecks: 0, nextCheckAt: this.now() } });
    await this.idle(await this.meta());
    return true;
  }

  /** One step of the AI turns: start the next turn's reply task (on its owner's account) and wait for it, then post the
   * reply and move on. Called by the object's alarm; without work it only keeps the self-expiry. */
  async alarm(ai?: RoomAiPorts): Promise<void> {
    const meta = await this.meta();
    if (!meta) return;
    const late = ai && meta.status === "open" ? [...(await this.storage.list<RoomRound>({ prefix: "late:" }))].find(([, value]) => value.turn?.notificationPending || value.turn?.nextCheckAt !== undefined && value.turn.nextCheckAt <= this.now()) : undefined;
    const roundKey = late?.[0] ?? "round";
    let round = late?.[1] ?? await this.storage.get<RoomRound>("round");
    const pending = await this.storage.get<Trigger>("pending");
    if (!late && !round?.turn && pending && ai) {
      // A newer learner message: a new round answers it (the rest of the old one is skipped, as when someone cuts in).
      await this.storage.delete("pending");
      const cast = await this.storage.get<RoomCast>("cast");
      const quiet = new Set(Object.values(await this.quiet()).flat());
      const state = cast && meta.status === "open" ? planRoomRound(cast, pending, await this.messages(), { quiet, online: new Set(this.online()) }) : null;
      round = state ? { trigger: pending, state } : undefined;
      if (round) await this.storage.put("round", round); else await this.storage.delete("round");
    }
    if (!round || !ai) {
      if (!round && meta.expiresAt && this.now() >= meta.expiresAt) return this.purge();
      if (!round) this.broadcast({ type: "ai", speaker: null });
      // Without reply tasks (no AI here) only the self-expiry stays scheduled.
      if (!ai) { if (meta.expiresAt) await this.storage.setAlarm?.(meta.expiresAt); return; }
      return this.idle(meta);
    }
    const cast = await this.storage.get<RoomCast>("cast");
    if (!round.turn) {
      const hour = meta.aiHour && this.now() - meta.aiHour.start < 60 * 60_000 ? meta.aiHour : { start: this.now(), turns: 0 };
      if (roundDone(round.state) || !cast || meta.status !== "open" || hour.turns >= ROOM_AI_TURNS_PER_HOUR) {
        await this.storage.delete("round");
        this.broadcast({ type: "ai", speaker: null });
        return this.idle(meta);
      }
      const speaker = round.state.selected[round.state.index], owner = aiOwner(cast, speaker);
      const forOthers = owner && owner.userId !== round.trigger.userId;
      const storedCap = owner && await this.storage.get<RoomOwnerCap>(`cap:${owner.userId}`);
      const perHour = storedCap === undefined ? ROOM_AI_TURNS_FOR_OTHERS_PER_HOUR : storedCap;
      if (!owner || forOthers && perHour !== null && (hour.forOthers?.[owner.userId] ?? 0) >= perHour) {
        if (owner && perHour !== null && !hour.notifiedOwners?.includes(owner.userId)) {
          const notifiedOwners = [...hour.notifiedOwners || [], owner.userId];
          await this.storage.put("meta", { ...meta, aiHour: { ...hour, notifiedOwners } });
          this.broadcast({ type: "notice", reason: "owner_cap", speaker, ownerId: owner.userId, perHour });
        }
        // Its owner left the room, or answered others enough this hour: the round goes on without it.
        await this.storage.put("round", { ...round, state: endTurn(recordPass(round.state, speaker as never), []).state });
        return this.idle(await this.meta());
      }
      round = { ...round, turn: { speaker, ownerId: owner.userId, jobId: crypto.randomUUID(), upto: meta.seq, capability: crypto.randomUUID() } };
      await this.storage.put("round", round);
      await this.storage.put("meta", { ...meta, aiHour: { ...hour, turns: hour.turns + 1,
        ...(forOthers ? { forOthers: { ...hour.forOthers, [owner.userId]: (hour.forOthers?.[owner.userId] ?? 0) + 1 } } : {}) } });
    }
    let turn = round.turn!;
    if (turn.nextCheckAt !== undefined && this.now() < turn.nextCheckAt && !turn.notificationPending)
      return this.idle(await this.meta());
    // Older persisted turns acquire the same fence before their first resumed submission.
    if (!turn.capability) turn = { ...turn, capability: crypto.randomUUID() };
    const persistTurn = async (fields: Partial<RoomTurn>): Promise<boolean> => {
      const current = await this.storage.get<RoomRound>(roundKey);
      if (current?.turn?.jobId !== turn.jobId) return false;
      // A notification can arrive while dispatch/status is awaited; it forbids reopening submission.
      if (fields.submitted === false && current.turn.notificationVersion) fields = { ...fields, submitted: true };
      turn = { ...current.turn, ...fields };
      await this.storage.put(roundKey, { ...current, turn });
      return true;
    };
    const suspend = async (): Promise<void> => {
      const current = await this.storage.get<RoomRound>(roundKey);
      if (current?.turn?.jobId !== turn.jobId) return;
      if (current.turn.notificationPending) return this.idle(await this.meta());
      await this.storage.put(lateKey(turn.jobId), { ...current, turn: { ...current.turn, notificationPending: false, nextCheckAt: undefined } });
      if (!late) await this.storage.put("round", { ...current, state: endTurn(recordPass(current.state, turn.speaker as never), []).state, turn: undefined });
      this.toOwner(turn.ownerId, { type: "notice", reason: "ai_pending", speaker: turn.speaker, turnId: turn.jobId });
      if (!late) this.broadcast({ type: "ai", speaker: null });
      await this.idle(await this.meta());
    };
    const recover = async (): Promise<void> => {
      const current = await this.storage.get<RoomRound>(roundKey);
      if (current?.turn?.jobId !== turn.jobId) return this.idle(await this.meta());
      // A completion raced the failed status read: consume it in the next alarm instead of losing it.
      if (current.turn.notificationPending) return this.idle(await this.meta());
      const terminal = Boolean(current.turn.notificationVersion);
      // A hello for unknown archived work permits one read, without restarting automatic polling.
      if (late && !terminal) return suspend();
      const checks = terminal ? current.turn.deliveryChecks ?? 0 : current.turn.recoveryChecks ?? 0;
      const delays = terminal ? ROOM_AI_DELIVERY_DELAYS_MS : ROOM_AI_RECOVERY_DELAYS_MS;
      if (checks >= delays.length) return suspend();
      const nextCheckAt = this.now() + delays[checks];
      await persistTurn({ ...(terminal ? { deliveryChecks: checks + 1 } : { recoveryChecks: checks + 1 }), nextCheckAt });
      await this.idle(await this.meta());
    };
    // The request is rebuilt from the room as it was when the turn started, so a retry reconnects to the same task.
    const before = (await this.messages()).filter(message => message.seq <= turn.upto);
    let response: ReplyResponse | null, input = "";
    if (!late) this.broadcast({ type: "ai", speaker: turn.speaker, ownerId: turn.ownerId, turnId: turn.jobId });
    try {
      // Only the pictures of the message that started the round go to the AI (a picture that cannot be read is left out).
      const total = round.trigger.images?.length ?? 0, blocks = turn.noImages ? [] : await this.imageBlocks(round.trigger);
      input = roomTurnInput(cast!, round.state, before, round.trigger.text, { sent: blocks.length, unseen: total - blocks.length });
      if (!turn.submitted) {
        // Persist before awaiting dispatch: a timeout is uncertain; check authoritative existence before any retry.
        if (!await persistTurn({ capability: turn.capability, submitted: true })) return;
        const receipt = await ai.submit(turn.ownerId, roomTaskBody(turn.speaker, input, turn.jobId, blocks),
          { roomId: meta.roomId, ownerId: turn.ownerId, capability: turn.capability! });
        if (receipt.status === "waiting_for_previous") {
          await persistTurn({ submitted: false });
          if ((turn.recoveryChecks ?? 0) >= ROOM_AI_RECOVERY_DELAYS_MS.length) return suspend();
          return recover();
        }
        if (!await persistTurn({ submissionConfirmed: true })) return;
      }
      // Consume the wake-up before the read; recovery covers a transient read after this signal.
      if (!await persistTurn({ capability: turn.capability, notificationPending: false, nextCheckAt: undefined })) return;
      response = await ai.waitFor(turn.ownerId, turn.jobId, { roomId: meta.roomId, ownerId: turn.ownerId, capability: turn.capability! });
    } catch (cause) {
      if (isTransientStudyTaskError(cause)) {
        return recover();
      } else response = failure(cause);
    }
    if (response?.statusCode === 404) {
      const observed = await this.storage.get<RoomRound>(roundKey);
      if (observed?.turn?.jobId !== turn.jobId) return this.idle(await this.meta());
      turn = observed.turn;
    }
    if (response?.statusCode === 404 && !turn.submissionConfirmed && !turn.notificationVersion) {
      // Dispatch timed out before a receipt: only an authoritative absence allows the same id to be submitted again.
      await persistTurn({ submitted: false });
      response = null;
    }
    // Either a receipt or a terminal notification proves dispatch. A missing projection cannot permit resubmission.
    if (response?.statusCode === 404 && (turn.submissionConfirmed || turn.notificationVersion)) return suspend();
    if (!response) return recover();
    // Closed, purged or replaced meanwhile: this result is not used.
    const current = await this.storage.get<RoomRound>(roundKey);
    if (!current?.turn || current.turn.jobId !== turn.jobId) return this.idle(await this.meta());
    const read = readReply(response, input), name = cast!.members.find(member => member.userId === turn.ownerId)?.nickname || "";
    // The owner's account takes no pictures: the same turn is asked once more without them (it still counts as one turn).
    if (!late && !read.ok && read.reason === "images_locked" && !turn.noImages && round.trigger.images?.length) {
      await this.storage.put(roundKey, { ...current, turn: { speaker: turn.speaker, ownerId: turn.ownerId, upto: turn.upto, jobId: crypto.randomUUID(), capability: crypto.randomUUID(), noImages: true } });
      return this.idle(await this.meta());
    }
    const speakerName = turn.speaker === "teacher" ? cast!.teacher.name : cast!.members.flatMap(member => member.teammates).find(mate => mate.id === turn.speaker)?.name || turn.speaker;
    const draft: RoomMessage | null = read.ok && read.answer
      ? { seq: turn.upto + 1, id: "draft", at: "", kind: "ai", speaker: turn.speaker, name: speakerName, ownerId: turn.ownerId, ownerNickname: name, text: read.answer } : null;
    const finished = finishRoomTurn(cast!, round.state, [...before, ...(draft ? [draft] : [])], round.trigger.text, input, response,
      Boolean((await this.storage.get<string[]>(quietKey(cast!.hostId)))?.includes("teacher")));
    if (finished.result.kind === "spoke") {
      const text = finished.result.text;
      const posted = await this.append((seq, at) => ({ seq, id: `msg-${this.id()}`, at, kind: "ai", turnId: turn.jobId, speaker: turn.speaker, name: speakerName, ownerId: turn.ownerId, ownerNickname: name, text }));
      if (posted && finished.result.state && turn.speaker !== "teacher") {
        const item: RoomMemory = { seq: posted.seq, speaker: turn.speaker, state: finished.result.state, at: posted.at };
        await this.storage.put(`${memoryPrefix(turn.ownerId)}${String(posted.seq).padStart(10, "0")}`, item);
        this.toOwner(turn.ownerId, { type: "memory", items: [item] });
      }
    } else if (finished.result.kind === "skipped") this.toOwner(turn.ownerId, { type: "notice", reason: finished.result.reason, speaker: turn.speaker });
    this.broadcast({ type: "ai_finished", turnId: turn.jobId });
    if (late) {
      await this.storage.delete(roundKey);
      const active = (await this.storage.get<RoomRound>("round"))?.turn;
      this.broadcast({ type: "ai", speaker: active?.speaker ?? null, ...(active ? { ownerId: active.ownerId, turnId: active.jobId } : {}) });
    }
    else await this.storage.put(roundKey, { ...round, state: finished.round, turn: undefined });
    await this.idle(await this.meta());
  }

  /** The trigger message's pictures as image blocks, read from the bucket; none when there is no bucket. */
  private async imageBlocks(trigger: Trigger): Promise<Record<string, unknown>[]> {
    const meta = await this.meta(), ports = this.options.images;
    if (!ports || !meta || !trigger.images?.length) return [];
    const blocks: Record<string, unknown>[] = [];
    for (const image of trigger.images) {
      const stored = await ports.read(roomImageKey(image.uploaderId, meta.roomId, image.id)).catch(() => null);
      if (stored) blocks.push({ type: "image", source: { type: "base64", media_type: stored.mediaType, data: stored.base64 } });
    }
    return blocks;
  }

  /** Members who left or were removed: their sockets close, and their teammates leave the room's cast. */
  async evict(userIds: readonly string[]): Promise<void> {
    for (const socket of this.sockets()) if (userIds.includes(socket.identity.userId)) socket.close(CLOSE_CODES.removed, "removed");
    const cast = await this.storage.get<RoomCast>("cast");
    for (const userId of userIds) await this.storage.put(`image-uploader:${userId}`, true);
    if (cast) await this.storage.put("cast", { ...cast, members: cast.members.filter(member => !userIds.includes(member.userId)) });
    for (const userId of userIds) await this.storage.delete(quietKey(userId));
    for (const [key, value] of await this.storage.list<RoomRound>({ prefix: "late:" })) if (value.turn && userIds.includes(value.turn.ownerId)) await this.storage.delete(key);
    const round = await this.storage.get<RoomRound>("round");
    if (round?.turn && userIds.includes(round.turn.ownerId)) {
      await this.storage.put("round", { ...round, state: endTurn(recordPass(round.state, round.turn.speaker as never), []).state, turn: undefined });
      await this.idle(await this.meta());
    }
  }
  /** The host closed the room: it stays readable, nobody can write, and the AIs stop. */
  async close(): Promise<void> {
    const meta = await this.meta();
    if (meta) await this.storage.put("meta", { ...meta, status: "closed" });
    await this.storage.delete("round");
    await this.storage.delete("pending");
    for (const key of (await this.storage.list({ prefix: "late:" })).keys()) await this.storage.delete(key);
    this.broadcast({ type: "closed" });
  }
  /** The room expired: everything in it goes. */
  async purge(): Promise<void> {
    // Persist the fence before any external R2 await. An already-authorized HTTP upload/ticket must not revive this room.
    await this.storage.put("purged", true);
    await this.close();
    for (const socket of this.sockets()) socket.close(CLOSE_CODES.purged, "expired");
    // A picture that cannot be deleted now is logged and does not stop the rest (the uploader's account deletion also takes it).
    await this.purgeImages().catch(() => console.error("[multiplayer] image_purge_failed"));
    await this.storage.deleteAll();
    // Room IDs are never reused. Retain this minimal tombstone for late requests that passed SQL membership before purge.
    await this.storage.put("purged", true);
  }
  /** Every picture uploaded to this room: those in messages, and any a member uploaded but never sent. Closing a room keeps them. */
  private async purgeImages(): Promise<void> {
    const ports = this.options.images, meta = await this.meta();
    if (!ports || !meta?.roomId) return;
    const keys = new Set<string>(), uploaders = new Set<string>((await this.storage.get<RoomCast>("cast"))?.members.map(member => member.userId));
    for (const key of (await this.storage.list({ prefix: "image-uploader:" })).keys()) uploaders.add(key.slice("image-uploader:".length));
    for (const message of await this.messages()) if (message.kind === "human") {
      uploaders.add(message.userId);
      for (const image of message.images || []) keys.add(roomImageKey(image.uploaderId, meta.roomId, image.id));
    }
    for (const userId of uploaders) {
      try { for (const key of await ports.list(roomImagePrefix(userId, meta.roomId))) keys.add(key); }
      catch { console.error("[multiplayer] image_purge_list_failed"); }
    }
    if (keys.size) await ports.remove([...keys]);
  }
  broadcast(frame: ServerFrame): void { for (const socket of this.sockets()) send(socket, frame); }
}
