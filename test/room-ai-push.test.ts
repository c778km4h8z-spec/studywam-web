import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { handlerChainCosts } from "./fixtures/room-handler-chain.ts";
import { studyTaskPorts as pinnedStudyTaskPorts } from "./fixtures/room-study-task-ports-2ac588cb.ts";
import { RoomCore, ROOM_AI_RECOVERY_DELAYS_MS, type RoomAiPorts, type RoomSocket, type RoomStorage } from "../cloudflare/api/multiplayer/roomCore.ts";
import { MultiplayerRoom } from "../cloudflare/api/multiplayer/roomObject.ts";
import { notifyRoomAiFinished, type RoomAiNotification, type RoomAiNotificationTarget } from "../cloudflare/api/multiplayer/roomAiNotification.ts";
import { consumeAsyncJobMessage, validMessage } from "../cloudflare/api/jobs/consumer.ts";
import { queueFetch } from "../cloudflare/api/jobs/legacy-runtime.ts";
import { cachedAccessDecision, roundOwner, studyTaskPorts } from "../cloudflare/api/teammates/roundService.ts";
import { createStudyJobHandlers } from "../cloudflare/compat/_lib/study-jobs.ts";
import { TransientStudyTaskError } from "../cloudflare/api/teammates/studyTaskTransient.ts";
import { applyFrame, initialRoomState } from "../src/multiplayer/roomState.ts";
import type { AsyncJobMessage } from "../cloudflare/api/types.ts";

const ROOM = "11111111-1111-4111-8111-111111111111", OWNER = "22222222-2222-4222-8222-222222222222";
const CAP = "33333333-3333-4333-8333-333333333333", JOB = "44444444-4444-4444-8444-444444444444";
const answer = { statusCode: 200, body: JSON.stringify({ content: [{ type: "text", text: "The answer" }] }) };
const cast = { title: "Room", hostId: OWNER, teacher: { id: "teacher" as const, role: "teacher" as const, name: "Teacher", personality: "", speakingStyle: "", teachingStyle: "" },
  members: [{ userId: OWNER, nickname: "Host", role: "host" as const, teammates: [] }] };
const target: RoomAiNotificationTarget = { roomId: ROOM, ownerId: OWNER, capability: CAP };
function storage() {
  const data = new Map<string, unknown>();
  let alarm = 0, alarms = 0;
  const ports: RoomStorage = { get: async <T,>(key: string) => structuredClone(data.get(key)) as T | undefined,
    put: async (key, value) => { data.set(key, structuredClone(value)); }, delete: async key => data.delete(key), deleteAll: async () => { data.clear(); },
    list: async <T,>({ prefix, startAfter, limit = Infinity }: { prefix: string; startAfter?: string; limit?: number }) => new Map([...data].filter(([key]) => key.startsWith(prefix) && (!startAfter || key > startAfter)).sort().slice(0, limit) as [string, T][]),
    setAlarm: async at => { alarm = at; alarms++; } };
  return { ports, data, alarm: () => alarm, alarms: () => alarms };
}
/** Actual Supabase-shaped select/insert/update chains, shared by the real status handler and terminal projection. */
function database(now: () => number) {
  let row: Record<string, any> | null = null, failReads = false;
  const rpcNames: string[] = [];
  const counts = { status: 0, projection: 0, insert: 0, update: 0, rpc: 0 };
  const client: any = { from: (table: string) => {
    assert.equal(table, "study_reply_jobs");
    let fields = "", change: Record<string, unknown> | undefined, operation = "read";
    const filters: Record<string, unknown> = {};
    const q: any = { select: (value: string) => { fields = value; return q; }, eq: (key: string, value: unknown) => { filters[key] = value; return q; },
      insert: (value: Record<string, unknown>) => { operation = "insert"; change = value; return q; },
      update: (value: Record<string, unknown>) => { operation = "update"; change = value; return q; },
      maybeSingle: async () => {
        if (change) { counts[operation as "insert" | "update"]++; row = { ...row, ...change }; }
        else {
          assert.ok(fields);
          counts[fields === "status,updated_at,cancel_requested_at,result_expired_at" ? "projection" : "status"]++;
          if (failReads) return { data: null, error: { code: "network_error" } };
        }
        const matches = row && Object.entries(filters).every(([key, value]) => row![key] === value);
        return { data: matches ? structuredClone(row) : null, error: null };
      } };
    return q;
  }, rpc: async (name: string) => { rpcNames.push(name); counts.rpc++; return { data: null, error: null }; } };
  const create = async (id: string) => client.from("study_reply_jobs").insert({ id, user_id: OWNER, status: "running", response: null,
    created_at: new Date(now()).toISOString(), updated_at: new Date(now()).toISOString(), started_at: new Date(now()).toISOString(),
    heartbeat_at: new Date(now()).toISOString(), provider_started_at: new Date(now()).toISOString(), attempt_count: 1, request_payload: {} }).eq("id", id).maybeSingle();
  const finish = async (status = "succeeded", cancelled = false, response = answer) => client.from("study_reply_jobs").update({ status, response: status === "succeeded" ? response : { statusCode: 500, body: "{}" },
    updated_at: new Date(now()).toISOString(), ...(cancelled ? { cancel_requested_at: new Date(now()).toISOString() } : {}) }).eq("id", row!.id).maybeSingle();
  return { client, counts, rpcNames, create, finish, row: () => row!, fail: (value: boolean) => { failReads = value; } };
}
async function fixture(clients = 1, inline = false, initialSeq = 0) {
  let clock = Date.parse("2026-11-07T00:00:00Z"), submits = 0, workers = 0, pauses = 0;
  const now = () => clock, store = storage(), db = database(now), sockets: RoomSocket[] = [];
  const frames: any[][] = [];
  for (let i = 0; i < clients; i++) {
    frames.push([]);
    sockets.push({ identity: { userId: OWNER, nickname: "Host", role: "host" }, send: text => frames[i].push(JSON.parse(text)), close: () => {} });
  }
  let core = new RoomCore(store.ports, () => sockets, { now });
  const queued: AsyncJobMessage[] = [];
  const env: any = { STUDY_JOBS: { send: async (message: AsyncJobMessage) => { queued.push(message); } },
    MULTIPLAYER_ROOMS: { idFromName: (id: string) => id, get: (id: string) => ({ fetch: async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)); assert.equal(id, body.roomId);
      return new Response(JSON.stringify({ ok: await core.taskFinished(body) }));
    } }) } };
  const statusHandlers = createStudyJobHandlers({ getClient: () => db.client, requireUser: async () => ({ id: OWNER }), now });
  let tasks: ReturnType<typeof studyTaskPorts>;
  let submitMode: "normal" | "missing" | "written" = "normal";
  let inlineResult = inline;
  const ai: RoomAiPorts = {
    submit: async (_owner, body, notification) => {
      submits++;
      tasks = studyTaskPorts(env, OWNER, { now, singleCheck: true, followHeldTask: false,
        pause: async ms => { pauses++; clock += ms; }, handlers: {
          submit: async () => {
            if (submitMode === "missing") throw new TransientStudyTaskError("dispatch never wrote");
            await db.create(String(body.jobId));
            await queueFetch(env, { roomNotification: notification })("https://queue/study-reply-worker-background", { body: JSON.stringify(body) });
            if (submitMode === "written") throw new TransientStudyTaskError("receipt lost");
            return { statusCode: 202, body: JSON.stringify({ status: "queued" }) };
          }, status: statusHandlers.status,
          worker: async () => { workers++; if (inlineResult) await db.finish(); return { statusCode: 202, body: JSON.stringify({ status: inlineResult ? "succeeded" : "ignored" }) }; },
        } });
      return tasks.submit(body);
    },
    waitFor: (_owner, jobId) => tasks.waitFor(jobId),
  };
  await core.issueTicket(ROOM, sockets[0].identity, "open", cast);
  if (initialSeq) store.data.set("meta", { ...(store.data.get("meta") as object), seq: initialSeq });
  await core.message(sockets[0], JSON.stringify({ type: "say", clientId: "client-notify-001", text: "@Teacher help" }));
  const run = () => core.alarm(ai);
  const notification = (): RoomAiNotification => { const turn = (store.data.get("round") as any).turn;
    return { roomId: ROOM, ownerId: OWNER, taskId: turn.jobId, capability: turn.capability, status: "succeeded", version: "succeeded:v1" }; };
  let notifications = 0;
  const consume = async (status = "ignored") => {
    let ack = 0, retry = 0;
    await consumeAsyncJobMessage({ body: queued[0], ack: () => { ack++; }, retry: () => { retry++; } }, env,
      { run: async () => ({ statusCode: 202, body: JSON.stringify({ status }) }),
        notifyRoom: (e, id, t) => { notifications++; return notifyRoomAiFinished(e, id, t, { client: db.client }); } });
    assert.equal(ack, 1); assert.equal(retry, 0);
  };
  return { store, db, frames, ai, run, env, queued, consume, notification, notifications: () => notifications, now, advance: (ms: number) => { clock += ms; },
    atAlarm: () => { clock = store.alarm(); }, core: () => core, inline: (value: boolean) => { inlineResult = value; },
    rebuild: () => { core = new RoomCore(store.ports, () => sockets, { now }); },
    counts: () => ({ submits, workers, pauses }), submitMode: (mode: typeof submitMode) => { submitMode = mode; } };
}
const replies = (frames: any[]) => frames.filter(frame => frame.type === "message" && frame.message.kind === "ai");

test("inline completion keeps one real status query and no follow loop, regardless of socket count", async () => {
  for (const clients of [1, 20]) {
    const f = await fixture(clients, true); await f.run();
    assert.deepEqual(f.db.counts, { status: 1, projection: 0, insert: 1, update: 1, rpc: 0 });
    assert.deepEqual(f.counts(), { submits: 1, workers: 1, pauses: 0 });
    assert.ok(f.frames.every(frames => replies(frames).length === 1));
    await f.consume();
    assert.deepEqual(f.db.counts, { status: 1, projection: 0, insert: 1, update: 1, rpc: 0 });
    assert.equal(f.notifications(), 0, "the delayed inline backup is ignored and cannot project or notify");
    await f.consume();
    assert.equal(f.db.counts.projection, 0, "duplicate ignored backups remain a zero-read path");
  }
});

test("room inline counts match an independent default-ports baseline including its ignored backup", async () => {
  const baselineModule = process.env.ROOM_AI_BASELINE_MODULE
    ? await import(pathToFileURL(process.env.ROOM_AI_BASELINE_MODULE).href)
    : { studyTaskPorts: pinnedStudyTaskPorts };
  const baselinePorts = baselineModule.studyTaskPorts as typeof studyTaskPorts;
  assert.notEqual(baselinePorts, studyTaskPorts, "baseline must be a pinned independent implementation, never the implementation under test");
  const room = await fixture(1, true); await room.run(); await room.consume();

  let clock = Date.parse("2026-11-07T00:00:00Z"), pauses = 0;
  const db = database(() => clock), handlers = createStudyJobHandlers({ getClient: () => db.client, requireUser: async () => ({ id: OWNER }), now: () => clock });
  const baseline = baselinePorts({} as any, OWNER, { now: () => clock, pause: async ms => { pauses++; clock += ms; }, handlers: {
    submit: async () => { await db.create(JOB); return { statusCode: 202, body: '{"status":"queued"}' }; },
    status: handlers.status,
    worker: async () => { await db.finish(); return { statusCode: 202, body: '{"status":"succeeded"}' }; },
  } });
  await baseline.submit({ jobId: JOB }); assert.deepEqual(await baseline.waitFor(JOB), answer);
  assert.deepEqual(db.counts, room.db.counts, "status reads and durable writes, including backup delivery, match baseline");
  assert.equal(pauses, room.counts().pauses);
  assert.equal(room.notifications(), 0);
});

test("external completion wakes one room; real Supabase reads and writes do not scale with clients", async () => {
  for (const clients of [1, 20]) {
    const f = await fixture(clients); await f.run();
    assert.equal(f.db.counts.status, 1); assert.equal(f.counts().pauses, 0, "ignored worker never follows");
    // Exercise the actual persisted schedule up to an externally completed 20-second task.
    f.atAlarm(); await f.run(); f.atAlarm(); await f.run(); f.advance(5000);
    await f.db.finish(); await f.consume("finished");
    assert.equal(f.db.counts.status, 3, "HTTP completion only stores a wake-up");
    const alarms = f.store.alarms(); await f.consume("finished");
    assert.equal(f.store.alarms(), alarms, "duplicate finished delivery does not reschedule the room alarm");
    await f.run(); await f.run();
    assert.deepEqual(f.db.counts, { status: 4, projection: 2, insert: 1, update: 1, rpc: 0 }, "each real terminal delivery preserves authoritative projection");
    assert.equal(f.counts().submits, 1);
    assert.ok(f.frames.every(frames => replies(frames).length === 1));
    assert.ok(!JSON.stringify(f.frames).includes(f.queued[0].family === "study_reply" && f.queued[0].roomNotification?.capability || "never"));
    const reconnect: any[] = [];
    await f.core().message({ identity: { userId: OWNER, nickname: "Host", role: "host" }, send: text => reconnect.push(JSON.parse(text)), close: () => {} }, JSON.stringify({ type: "hello", after: 1 }));
    assert.equal(reconnect.filter(frame => frame.type === "messages").flatMap(frame => frame.messages).filter((m: any) => m.kind === "ai").length, 1);
    assert.equal(f.db.counts.status, 4, "hello backfills the persisted log without task queries");
  }
});

test("hello snapshots an active persisted turn and restores the client thinking state", async () => {
  const f = await fixture(); await f.run();
  const received: any[] = [];
  await f.core().message({ identity: { userId: OWNER, nickname: "Host", role: "host" }, send: text => received.push(JSON.parse(text)), close: () => {} }, JSON.stringify({ type: "hello", after: 0 }));
  const snapshot = received.find(frame => frame.type === "ai");
  assert.deepEqual(snapshot, { type: "ai", speaker: "teacher", ownerId: OWNER, turnId: f.notification().taskId });
  let state = initialRoomState();
  for (const frame of received) state = applyFrame(state, frame);
  assert.equal(state.thinking?.speaker, "teacher");
  assert.equal(f.db.counts.status, 1, "hello reads room storage and does not query the task");
});

test("non-room held-task baseline really polls 21 times over 20 seconds", async () => {
  let clock = Date.parse("2026-11-07T00:00:00Z"); const started = clock, db = database(() => clock);
  await db.create(JOB);
  const handlers = createStudyJobHandlers({ getClient: () => db.client, requireUser: async () => ({ id: OWNER }), now: () => clock });
  const p = pinnedStudyTaskPorts({} as any, OWNER, { now: () => clock, singleCheck: true,
    handlers: { submit: async () => ({ statusCode: 202, body: '{"status":"queued"}' }), status: handlers.status,
      worker: async () => ({ statusCode: 202, body: '{"status":"ignored"}' }) },
    pause: async ms => { clock += ms; if (clock - started >= 20_000) await db.finish(); } });
  await p.submit({ jobId: JOB }); assert.deepEqual(await p.waitFor(JOB), answer);
  assert.equal(db.counts.status, 21); assert.equal(db.counts.update, 1);
});

test("legacy shared two-second polling baseline really reads 11 times over 20 seconds", async () => {
  let clock = Date.parse("2026-11-07T00:00:00Z"); const started = clock, db = database(() => clock);
  await db.create(JOB);
  const handlers = createStudyJobHandlers({ getClient: () => db.client, requireUser: async () => ({ id: OWNER }), now: () => clock });
  const p = pinnedStudyTaskPorts({} as any, OWNER, { now: () => clock,
    handlers: { submit: async () => ({ statusCode: 202, body: '{"status":"queued"}' }), status: handlers.status },
    pause: async ms => { clock += ms; if (clock - started >= 20_000) await db.finish(); } });
  await p.submit({ jobId: JOB }); assert.deepEqual(await p.waitFor(JOB), answer);
  assert.deepEqual(db.counts, { status: 11, projection: 0, insert: 1, update: 1, rpc: 0 });
});

test("authoritative failure and cancellation wake the turn, without posting fake success", async () => {
  for (const cancelled of [false, true]) {
    const f = await fixture(); await f.run(); await f.db.finish(cancelled ? "running" : "failed", cancelled);
    await f.consume("finished"); await f.run();
    assert.equal(replies(f.frames[0]).length, 0);
    assert.ok(f.frames[0].some(frame => frame.type === "notice" && frame.reason === "ai_failed"));
    assert.equal(f.db.counts.status, 2); assert.equal(f.db.counts.projection, 1);
  }
});

test("running tasks never notify; invalid internal targets are discarded", async () => {
  const f = await fixture(); await f.run(); const alarms = f.store.alarms(); await f.consume();
  assert.equal(f.store.alarms(), alarms); assert.equal(f.db.counts.projection, 0);
  assert.equal(f.notifications(), 0, "ignored while running cannot wake the room");
  await f.consume("finished");
  assert.equal(f.store.alarms(), alarms, "a nonterminal authoritative projection cannot wake the room");
  assert.equal(f.db.counts.projection, 1);
  assert.equal(f.notifications(), 1);
  await f.db.finish(); f.atAlarm(); await f.run();
  assert.equal(replies(f.frames[0]).length, 1, "the scheduled bounded check still discovers a lost completion signal");
  for (const roomNotification of [{ ...target, capability: "bad" }, { ...target, ownerId: "bad" }, { ...target, text: "private" }])
    assert.equal(validMessage({ family: "study_reply", jobId: JOB, roomNotification }), false);
  const sent: AsyncJobMessage[] = [];
  await queueFetch({ STUDY_JOBS: { send: async (message: AsyncJobMessage) => { sent.push(message); } } } as any)("https://queue/study-reply-worker-background", { body: JSON.stringify({ jobId: JOB, roomNotification: target }) });
  assert.deepEqual(sent, [{ family: "study_reply", jobId: JOB }], "public request data never becomes an internal target");
});

test("cross-room, task, owner and capability signals fail; duplicate versions and cleared turns never wake", async () => {
  const f = await fixture(); await f.run(); const n = f.notification(), alarms = f.store.alarms();
  for (const bad of [{ ...n, roomId: OWNER }, { ...n, ownerId: ROOM }, { ...n, taskId: JOB }, { ...n, capability: CAP }])
    assert.equal(await f.core().taskFinished(bad), false);
  assert.equal(f.store.alarms(), alarms);
  assert.equal(await f.core().taskFinished(n), true); const accepted = f.store.alarms();
  f.rebuild(); assert.equal(await f.core().taskFinished(n), true); assert.equal(f.store.alarms(), accepted);
  assert.equal(await f.core().taskFinished({ ...n, status: "failed", version: "cancel:v2" }), true);
  assert.equal(await f.core().taskFinished(n), true);
  assert.equal(f.store.alarms(), accepted, "terminal versions, including out-of-order duplicates, cannot add alarms");
  await f.core().close(); assert.equal(await f.core().taskFinished(n), false);
  const removed = await fixture(); await removed.run(); const old = removed.notification();
  await removed.core().evict([OWNER]); assert.equal(await removed.core().taskFinished(old), false);
  const purged = await fixture(); await purged.run(); const gone = purged.notification();
  await purged.core().purge(); assert.equal(await purged.core().taskFinished(gone), false);
});

test("completion before submit receipt is persisted and processed exactly once", async () => {
  const f = await fixture(); let submitted = 0;
  const ai: RoomAiPorts = { submit: async (_owner, _body, t) => {
    submitted++; assert.ok((f.store.data.get("round") as any).turn.submitted);
    const turn = (f.store.data.get("round") as any).turn;
    assert.equal(await f.core().taskFinished({ ...t!, taskId: turn.jobId, status: "succeeded", version: "early" }), true);
    return { status: "queued" };
  }, waitFor: async () => answer };
  await f.core().alarm(ai); await f.core().alarm(ai);
  assert.equal(submitted, 1); assert.equal(replies(f.frames[0]).length, 1);
});

test("lost notifications and temporary reads use eight persisted exponential retries then stop", async () => {
  const f = await fixture(); await f.run();
  let elapsed = 0;
  for (const delay of ROOM_AI_RECOVERY_DELAYS_MS) {
    assert.equal(f.store.alarm() - f.now(), delay); elapsed += delay;
    const before = f.db.counts.status;
    await f.run(); assert.equal(f.db.counts.status, before, "early alarms cannot bypass backoff");
    f.atAlarm(); f.rebuild(); await f.run();
  }
  assert.ok(elapsed >= 12 * 60_000); assert.equal(f.db.counts.status, 9); assert.equal(f.counts().submits, 1);
  for (let i = 0; i < 5; i++) await f.run(); assert.equal(f.db.counts.status, 9);
  assert.equal(replies(f.frames[0]).length, 0);
  const transient = await fixture(); await transient.run(); transient.db.fail(true);
  const n = transient.notification(); await transient.core().taskFinished(n); await transient.run();
  const alarm = transient.store.alarm(); await transient.core().taskFinished(n);
  assert.equal(transient.store.alarm(), alarm, "consumed signal cannot force an immediate loop");
});

test("eight exhausted checks suspend unknown work and deliver late results once without replacing new work", async () => {
  const f = await fixture(); await f.run();
  const late = f.notification();
  for (let index = 0; index < ROOM_AI_RECOVERY_DELAYS_MS.length; index++) { f.atAlarm(); f.rebuild(); await f.run(); }
  assert.equal(f.db.counts.status, 9, "one initial lookup plus exactly eight recovery lookups");
  assert.equal(f.counts().submits, 1, "recovery never invokes the model again");
  assert.equal(f.counts().workers, 1, "recovery never runs a duplicate worker/model invocation");
  assert.equal((f.store.data.get("round") as any).turn, undefined, "exhaustion removes the active turn");
  assert.ok(f.frames[0].some(frame => frame.type === "notice" && frame.reason === "ai_pending"));
  assert.equal(f.db.row().status, "needs_reconcile", "the existing 13-minute status recovery rule is preserved");
  assert.equal(f.db.counts.update, 1, "only the existing status recovery write occurs; exhaustion adds none");
  assert.ok(f.db.rpcNames.every(name => !/refund|settle|cancel/.test(name)), "exhaustion does not refund or fail the task");
  f.rebuild(); await f.run();
  assert.equal(f.store.data.has("round"), false, "the following alarm removes the finished round");
  assert.ok(f.frames[0].some(frame => frame.type === "ai" && frame.speaker === null), "AI thinking is explicitly ended");

  let state = applyFrame(initialRoomState(), { type: "ai", speaker: "teacher", ownerId: OWNER });
  for (const frame of f.frames[0]) state = applyFrame(state, frame);
  assert.equal(state.thinking, null);
  const reconnect: any[] = [];
  await f.core().message({ identity: { userId: OWNER, nickname: "Host", role: "host" }, send: text => reconnect.push(JSON.parse(text)), close: () => {} }, JSON.stringify({ type: "hello", after: 0 }));
  state = applyFrame(state, { type: "ai", speaker: "teacher", ownerId: OWNER });
  for (const frame of reconnect) state = applyFrame(state, frame);
  assert.equal(state.thinking, null, "welcome/backfill after reconnect cannot restore stale thinking");
  assert.equal(f.db.counts.status, 9, "hello snapshot clears stale thinking without another task lookup");

  await f.db.finish();
  assert.equal(await f.core().taskFinished(late), true);
  assert.equal(await f.core().taskFinished(late), true);
  await f.core().message({ identity: { userId: OWNER, nickname: "Host", role: "host" }, send: () => {}, close: () => {} }, JSON.stringify({ type: "say", clientId: "client-new-pending", text: "@Teacher next" }));
  await f.run();
  assert.equal(replies(f.frames[0]).length, 1);
  assert.ok(f.store.data.has("pending"), "late delivery preserves a newly queued question");
  assert.equal(await f.core().taskFinished(late), false);
  const replay: any[] = [];
  await f.core().message({ identity: { userId: OWNER, nickname: "Host", role: "host" }, send: text => replay.push(JSON.parse(text)), close: () => {} }, JSON.stringify({ type: "hello", after: 0 }));
  assert.equal(replay.filter(frame => frame.type === "messages").flatMap(frame => frame.messages).filter((message: any) => message.kind === "ai").length, 1);
  f.inline(true);
  await f.core().message({ identity: { userId: OWNER, nickname: "Host", role: "host" }, send: () => {}, close: () => {} }, JSON.stringify({ type: "say", clientId: "client-after-timeout", text: "@Teacher try again" }));
  await f.run();
  assert.equal(f.counts().submits, 2, "the next message creates exactly one new model call");
  assert.equal(replies(f.frames[0]).length, 2, "the next inline completion succeeds");
});

test("suspended task fences survive close, eviction, purge and a transient late read", async () => {
  for (const action of ["close", "evict", "purge", "transient"] as const) {
    const f = await fixture(); await f.run(); const notification = f.notification();
    for (const _ of ROOM_AI_RECOVERY_DELAYS_MS) { f.atAlarm(); await f.run(); }
    await f.run();
    if (action === "transient") {
      await f.db.finish(); f.db.fail(true);
      assert.equal(await f.core().taskFinished(notification), true); await f.run();
      const reads = f.db.counts.status;
      await f.run(); await f.run();
      assert.equal(f.db.counts.status, reads, "late read failures do not restart polling");
      f.db.fail(false); assert.equal(await f.core().taskFinished(notification), true); f.atAlarm(); await f.run();
      assert.equal(replies(f.frames[0]).length, 1);
    } else {
      if (action === "evict") await f.core().evict([OWNER]); else await f.core()[action]();
      assert.equal(await f.core().taskFinished(notification), false);
      await f.run(); assert.equal(replies(f.frames[0]).length, 0);
      assert.equal([...f.store.data.keys()].filter(key => key.startsWith("late:")).length, 0);
    }
  }
});

test("a late answer leaves an already active new turn and its thinking snapshot intact", async () => {
  const f = await fixture(); await f.run(); const old = f.notification();
  for (const _ of ROOM_AI_RECOVERY_DELAYS_MS) { f.atAlarm(); await f.run(); }
  await f.run();
  await f.core().message({ identity: { userId: OWNER, nickname: "Host", role: "host" }, send: () => {}, close: () => {} }, JSON.stringify({ type: "say", clientId: "client-new-active", text: "@Teacher next" }));
  const ai: RoomAiPorts = { submit: async () => ({ status: "queued" }), waitFor: async (_owner, id) => id === old.taskId ? answer : null };
  await f.core().alarm(ai);
  const active = structuredClone(f.store.data.get("round"));
  assert.equal(await f.core().taskFinished(old), true); await f.core().alarm(ai);
  assert.deepEqual(f.store.data.get("round"), active);
  assert.equal(replies(f.frames[0]).length, 1);
  assert.deepEqual(f.frames[0].at(-1), { type: "ai", speaker: "teacher", ownerId: OWNER, turnId: (active as any).turn.jobId });
});

test("hello wakes suspended work once when the completion notification was lost", async () => {
  const f = await fixture(); await f.run();
  for (const _ of ROOM_AI_RECOVERY_DELAYS_MS) { f.atAlarm(); await f.run(); }
  await f.run(); await f.db.finish();
  const socket = { identity: { userId: OWNER, nickname: "Host", role: "host" as const }, send: () => {}, close: () => {} };
  const before = f.db.counts.status;
  await f.core().message(socket, JSON.stringify({ type: "hello", after: 0 }));
  await f.core().message(socket, JSON.stringify({ type: "hello", after: 0 }));
  assert.equal(f.db.counts.status, before, "hello only schedules work in DO storage");
  await f.run(); await f.run();
  assert.equal(f.db.counts.status, before + 1);
  assert.equal(replies(f.frames[0]).length, 1);
});

/** DOM delivery harness follows the existing multiplayer-client.test.ts RoomView pattern. */
async function roomViewDom() {
  const { mount, window } = await import("./support-dom.ts");
  const previousMedia = Object.getOwnPropertyDescriptor(window, "matchMedia");
  const previousObserver = Object.getOwnPropertyDescriptor(globalThis, "MutationObserver");
  Object.defineProperty(window, "matchMedia", { configurable: true, value: (media: string) => ({
    media, matches: false, addEventListener() {}, removeEventListener() {},
  }) });
  Object.defineProperty(globalThis, "MutationObserver", { configurable: true, value: window.MutationObserver });
  const React = await import("react");
  const { createServer } = await import("vite");
  const { default: reactPlugin } = await import("@vitejs/plugin-react");
  const { resolve } = await import("node:path");
  const root = new URL("../", import.meta.url).pathname;
  const entitlement = resolve(root, "src/account/EntitlementProvider.tsx");
  const compression = resolve(root, "src/images/imageCompression.ts");
  const vite = await createServer({ root, cacheDir: "/tmp/studywam-room-ai-push-vite", configFile: false, envFile: false,
    define: { "import.meta.env.VITE_SUPABASE_URL": JSON.stringify(""), "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("") },
    server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", logLevel: "silent",
    optimizeDeps: { noDiscovery: true, include: [] }, plugins: [reactPlugin(), { name: "room-ai-test-boundaries", enforce: "pre",
      load(id) {
        if (id === entitlement) return 'export const useEntitlement = () => ({ canUploadImages: true, allFreeMode: true, entitlement: { planKey: "free" } });';
        if (id === compression) return 'export const readImagesAsCompressedBase64 = async files => ({ images: files.map(file => ({ base64: "AAAA", dataUrl: "data:image/png;base64,AAAA", mediaType: "image/png", blob: file })), errors: [] });';
      } }] });
  // Close even if SSR loading or mounting fails before restore is returned.
  test.after(() => vite.close());
  class Socket {
    readyState = 0; sent: any[] = []; onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null; onclose: (() => void) | null = null; onerror = null;
    send(text: string) { this.sent.push(JSON.parse(text)); } close() { this.readyState = 3; }
    open() { this.readyState = 1; this.onopen?.(); }
    frame(frame: unknown) { this.onmessage?.({ data: JSON.stringify(frame) }); }
  }
  const socket = new Socket();
  const originalSocket = Object.getOwnPropertyDescriptor(globalThis, "WebSocket");
  const originalCustomEvent = Object.getOwnPropertyDescriptor(globalThis, "CustomEvent");
  const originalFetch = globalThis.fetch;
  Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: class { constructor() { return socket; } } });
  Object.defineProperty(globalThis, "CustomEvent", { configurable: true, value: window.CustomEvent });
  const { default: RoomView } = await vite.ssrLoadModule("/src/multiplayer/RoomView.tsx");
  const room = { id: ROOM, title: "Room", hostId: OWNER, status: "open", teacher: { name: "Teacher" }, members: [{ userId: OWNER, nickname: "Host", role: "host", teammates: [] }] };
  globalThis.fetch = (async (_url, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    return new Response(JSON.stringify(body.action === "ticket" ? { socket: "/socket" } : { room }));
  }) as typeof fetch;
  const view = await mount(() => React.createElement(RoomView, { roomId: ROOM, ownerId: OWNER, auth: { accessToken: "fixture" }, remember: false, onBack: () => {}, onLeft: () => {} }));
  return { view, React, socket, restore: async () => {
    view.unmount(); await vite.close();
    if (previousMedia) Object.defineProperty(window, "matchMedia", previousMedia); else Reflect.deleteProperty(window, "matchMedia");
    if (previousObserver) Object.defineProperty(globalThis, "MutationObserver", previousObserver); else Reflect.deleteProperty(globalThis, "MutationObserver");
    if (originalSocket) Object.defineProperty(globalThis, "WebSocket", originalSocket); else Reflect.deleteProperty(globalThis, "WebSocket");
    if (originalCustomEvent) Object.defineProperty(globalThis, "CustomEvent", originalCustomEvent); else Reflect.deleteProperty(globalThis, "CustomEvent");
    globalThis.fetch = originalFetch;
  } };
}

test("notification-to-visible latency compares the legacy 2-second phase with real room frames and DOM", async () => {
  const exampleNetworkBudgetMs = 80, examplePaintBudgetMs = 16;
  const samples: { completionAtMs: number; legacyPollAtMs: number; legacyStateReadyLatencyMs: number; legacyMessageVisibleInReducer: boolean;
    legacyStatusReads: number; notificationStateReadyAtMs: number; notificationStateReadyLatencyMs: number; notificationStatusReads: number; notificationProjectionReads: number }[] = [];
  const runLegacyRoom = async (completionAtMs: number) => {
    const room = await fixture(), startedAt = room.now(); let finished = false;
    const handlers = createStudyJobHandlers({ getClient: () => room.db.client, requireUser: async () => ({ id: OWNER }), now: room.now });
    const ports = pinnedStudyTaskPorts({} as any, OWNER, { now: room.now, handlers: {
      submit: async event => { await room.db.create(String(JSON.parse(String((event as { body: string }).body)).jobId)); return { statusCode: 202, body: '{"status":"queued"}' }; },
      status: handlers.status,
    }, pause: async ms => {
      const targetAt = room.now() + ms, terminalAt = startedAt + completionAtMs;
      if (!finished && targetAt >= terminalAt) {
        room.advance(terminalAt - room.now()); await room.db.finish(); finished = true;
      }
      room.advance(targetAt - room.now());
    } });
    await room.core().alarm({ submit: (_owner, body) => ports.submit(body), waitFor: (_owner, jobId) => ports.waitFor(jobId) });
    assert.ok(finished, "legacy fake task reaches terminal at the requested clock instant");
    assert.equal(replies(room.frames[0]).length, 1, "legacy polling result is posted by RoomCore");
    let state = initialRoomState();
    for (const frame of room.frames[0]) state = applyFrame(state, frame);
    assert.equal(state.messages.find(message => message.kind === "ai")?.text, "The answer", "actual RoomCore frame reaches client roomState");
    return { room, startedAt, pollAtMs: room.now() - startedAt, statusReads: room.db.counts.status, state };
  };
  for (const completionAtMs of [20_000, 20_001, 21_000, 21_999]) {
    // The old shared task-port polling loop runs inside the same RoomCore execution path.
    const legacy = await runLegacyRoom(completionAtMs), legacyPollAtMs = legacy.pollAtMs;
    assert.equal(legacy.statusReads, Math.floor(legacyPollAtMs / 2_000) + 1, "each real legacy status poll is counted from the fake clock");

    const f = await fixture(); const startedAt = f.now(); await f.run(); f.atAlarm(); await f.run(); f.atAlarm(); await f.run();
    f.advance(startedAt + completionAtMs - f.now()); await f.db.finish(); await f.consume("finished");
    const before = f.frames[0].length;
    await f.run();
    const added = f.frames[0].slice(before);
    let state = initialRoomState();
    state = applyFrame(state, { type: "ai", speaker: "teacher", ownerId: OWNER });
    for (const frame of added) state = applyFrame(state, frame);
    assert.equal(state.thinking, null, `reducer clears thinking at terminal=${completionAtMs}`);
    assert.equal(replies(f.frames[0]).length, 1);
    assert.deepEqual(f.db.counts, { status: 4, projection: 1, insert: 1, update: 1, rpc: 0 },
      `single terminal notification at ${completionAtMs}ms costs one notification projection and no duplicate projection`);
    const notificationStateReadyAtMs = f.now() - startedAt;
    samples.push({ completionAtMs, legacyPollAtMs, legacyStateReadyLatencyMs: legacyPollAtMs - completionAtMs, legacyMessageVisibleInReducer: true, legacyStatusReads: legacy.statusReads,
      notificationStateReadyAtMs, notificationStateReadyLatencyMs: notificationStateReadyAtMs - completionAtMs,
      notificationStatusReads: f.db.counts.status, notificationProjectionReads: f.db.counts.projection });
  }

  // Representative old and new paths traverse the same mounted RoomView hook, frame parser, reducer and DOM.
  const legacyDomRoom = await runLegacyRoom(20_000);
  const f = await fixture(1, false, 10); const domStartedAt = f.now(); await f.run(); f.atAlarm(); await f.run(); f.atAlarm(); await f.run();
  const dom = await roomViewDom();
  try {
    await dom.React.act(async () => { dom.socket.open(); });
    const before = f.frames[0].length;
    for (const frame of legacyDomRoom.room.frames[0]) await dom.React.act(async () => { dom.socket.frame(frame); });
    assert.ok(dom.view.find('[role="log"]').textContent?.includes("The answer"), "the actual old poll result frame is visible in mounted RoomView");
    assert.equal(legacyDomRoom.room.now() - legacyDomRoom.startedAt, 20_000, "old DOM frame is delivered at its measured poll time");
    assert.equal(dom.view.find('[role="log"]').textContent?.includes("New notification answer"), false, "new answer must not already exist before its notification");
    for (const frame of f.frames[0]) if (frame.type === "ai") await dom.React.act(async () => { dom.socket.frame(frame); });
    assert.ok(dom.view.find(".msc-room-thinking"), "the mounted UI visibly shows the new path's active AI turn before notification");
    f.advance(domStartedAt + 20_000 - f.now()); await f.db.finish("succeeded", false, { statusCode: 200, body: JSON.stringify({ content: [{ type: "text", text: "New notification answer" }] }) }); await f.consume("finished");
    await f.run();
    const newFrames = f.frames[0].slice(before);
    const oldReply = replies(legacyDomRoom.room.frames[0])[0].message, newReply = replies(newFrames)[0].message;
    assert.notEqual(newReply.seq, oldReply.seq, "independent old and new generated messages have distinct sequence numbers");
    assert.notEqual(newReply.id, oldReply.id, "new notification carries a different message identity");
    assert.equal(newReply.text, "New notification answer");
    for (const frame of newFrames) await dom.React.act(async () => { dom.socket.frame(frame); });
    for (const frame of newFrames) await dom.React.act(async () => { dom.socket.frame(frame); });
    assert.equal(dom.view.findAll(".msc-room-thinking").length, 0, "the actual RoomView DOM removes the thinking indicator");
    assert.equal(dom.view.find('[role="log"]').textContent?.split("New notification answer").length, 2, "the distinct newly notified answer is visible exactly once");
    assert.equal(f.now() - domStartedAt, 20_000, "new path's client-visible DOM update is assigned the real fake-clock completion time in the zero-delay fixture");
  } finally { await dom.restore(); }

  const result = { measurement: "fake-clock; no provider/model call", transport: "both old polling and new notification run through real RoomCore alarms; synchronous fake network", client: "actual roomState reducer for all samples; one old and one new case feed real RoomCore frames through the mounted RoomView and JSDOM; DOM assertion is logical visibility, not browser paint timing", budgetOverlay: { networkMs: exampleNetworkBudgetMs, paintMs: examplePaintBudgetMs, totalMs: exampleNetworkBudgetMs + examplePaintBudgetMs,
      note: "illustrative added budgets only; neither network delay nor browser paint was measured" }, samples };
  const output = process.env.ROOM_AI_LATENCY_OUT;
  if (output) { await mkdir(dirname(output), { recursive: true }); await writeFile(output, `${JSON.stringify(result, null, 2)}\n`); }
  assert.deepEqual(samples.map(sample => sample.legacyStateReadyLatencyMs), [0, 1_999, 1_000, 1]);
  assert.deepEqual(samples.map(sample => sample.notificationStateReadyLatencyMs), [0, 0, 0, 0]);
  assert.deepEqual(samples.map(sample => sample.legacyPollAtMs), [20_000, 22_000, 22_000, 22_000]);
});

test("uncertain submit checks existence; only a confirmed missing job permits bounded same-id resubmission", async () => {
  for (const mode of ["missing", "written"] as const) {
    const f = await fixture(); f.submitMode(mode); await f.run();
    const jobId = (f.store.data.get("round") as any).turn.jobId;
    f.submitMode("normal"); f.atAlarm(); await f.run();
    if (mode === "missing") { assert.equal(f.counts().submits, 1); f.atAlarm(); await f.run(); assert.equal(f.counts().submits, 2); }
    else assert.equal(f.counts().submits, 1);
    assert.equal((f.store.data.get("round") as any).turn.jobId, jobId);
    assert.equal(f.db.counts.insert, 1);
  }
});

test("legacy persisted turns acquire capabilities and the namespace route validates before waking", async () => {
  const f = await fixture(); await f.run(); const round = f.store.data.get("round") as any;
  delete round.turn.capability; delete round.turn.submitted; delete round.turn.submissionConfirmed; delete round.turn.nextCheckAt;
  await f.store.ports.put("round", round); f.rebuild(); await f.run();
  assert.match((f.store.data.get("round") as any).turn.capability, /^[0-9a-f-]{36}$/);
  const object = new MultiplayerRoom({ storage: f.store.ports, acceptWebSocket: () => {}, getWebSockets: () => [] }, {} as any,
    { touch: async () => {}, ai: f.ai });
  const post = (body: unknown) => object.fetch(new Request("https://room/task-finished", { method: "POST", body: JSON.stringify(body) }));
  assert.equal((await post({ ...f.notification(), text: "private" })).status, 400);
  assert.deepEqual(await (await post(f.notification())).json(), { ok: true });
});


test("room owner ports retain actual auth and admission caches across tasks, with targets scoped to job ids", async () => {
  const store = storage(), queued: AsyncJobMessage[] = [];
  let factories = 0, userReads = 0, admissionReads = 0;
  let source: import("../cloudflare/api/multiplayer/roomAiNotification.ts").RoomAiNotificationSource | undefined;
  const env: any = { STUDY_JOBS: { send: async (message: AsyncJobMessage) => { queued.push(message); } } };
  const object = new MultiplayerRoom({ storage: store.ports, acceptWebSocket: () => {}, getWebSockets: () => [] }, env,
    { touch: async () => {}, taskPorts: (e, owner, options) => {
      factories++; source = options?.roomNotification;
      const requireUser = roundOwner(owner);
      const access = cachedAccessDecision(async () => { admissionReads++; return "ok"; });
      const client: any = { auth: { admin: { getUserById: async () => { userReads++; return { data: { user: { id: owner } }, error: null }; } } } };
      return studyTaskPorts(e, owner, { ...options, handlers: {
        submit: async (event: any) => {
          await requireUser(event, client); await access(client, owner, "solve");
          await queueFetch(e, { roomNotification: options?.roomNotification })("https://queue/study-reply-worker-background", { body: event.body });
          return { statusCode: 202, body: '{"status":"queued"}' };
        }, status: async () => ({ statusCode: 200, body: JSON.stringify({ status: "succeeded", response: answer }) }),
        worker: async () => ({ statusCode: 202, body: '{"status":"succeeded"}' }),
      } });
    } });
  const socket: RoomSocket = { identity: { userId: OWNER, nickname: "Host", role: "host" }, send: () => {}, close: () => {} };
  await object.core.issueTicket(ROOM, socket.identity, "open", cast);
  for (let index = 0; index < 2; index++) {
    await object.core.message(socket, JSON.stringify({ type: "say", clientId: `client-owner-cache-${index}`, text: "@Teacher help" }));
    await object.alarm(); await object.alarm();
  }
  assert.deepEqual({ factories, userReads, admissionReads }, { factories: 1, userReads: 1, admissionReads: 1 });
  const first = queued[0], second = queued[1];
  assert.ok(first.family === "study_reply" && second.family === "study_reply");
  assert.notEqual(first.roomNotification?.capability, second.roomNotification?.capability);
  assert.equal(typeof source, "function");
  if (typeof source === "function") { assert.equal(source(first.jobId), undefined); assert.deepEqual(source(second.jobId), second.roomNotification); }
});


test("pinned baseline and room costs traverse real submit, claim, receipt and terminal handler chains", async () => {
  const snapshots: Awaited<ReturnType<typeof handlerChainCosts>>[] = [];
  for (const clients of [1, 20]) {
    for (const scenario of ["baseline-inline", "room-inline", "legacy-poll", "room-external"] as const) {
      snapshots.push(await handlerChainCosts(clients, scenario));
    }
  }
  for (const clients of [1, 20]) {
    const select = (scenario: string) => snapshots.find(row => row.clients === clients && row.scenario === scenario)!;
    assert.equal(select("legacy-poll").statusReads, 11);
    assert.equal(select("room-external").statusReads, 4);
    assert.equal(select("room-external").projectionReads, 1);
    assert.equal(select("room-inline").statusReads, 1);
    for (const scenario of ["baseline-inline", "room-inline", "legacy-poll", "room-external"]) {
      const row = select(scenario);
      assert.deepEqual([row.otherTaskReads, row.inserts, row.updates, row.rpc, row.taskWrites],
        scenario === "legacy-poll" ? [2, 1, 1, 7, 2] : [3, 1, 1, 8, 2],
        `${scenario}: disclose all handler task-table operations and RPC calls, including admission/claim/receipt`);
    }
    assert.deepEqual({ ...select("baseline-inline"), scenario: "room-inline" }, select("room-inline"));
  }
  for (const scenario of ["baseline-inline", "room-inline", "legacy-poll", "room-external"]) {
    assert.deepEqual({ ...snapshots.find(row => row.clients === 1 && row.scenario === scenario), clients: 20 }, snapshots.find(row => row.clients === 20 && row.scenario === scenario));
  }
  const output = process.env.ROOM_AI_COSTS_OUT;
  if (output) {
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, `${JSON.stringify({ scope: "Task status query cost only; other task reads, writes and RPCs are separately disclosed. Not total application/database cost.", boundaries: "Actual RoomCore/task ports/submit/status/worker/consumer/projection; deterministic PostgREST/RPC and Auth/Queue/DO transport doubles; model double invokes receipt lifecycle, no reservation or billing-model execution; live SQL concurrency excluded.", baseline: "origin/main 2ac588cb2088edc6969a4026c28d5bdc0c5d7b9f pinned studyTaskPorts", snapshots }, null, 2)}\n`);
  }
});


test("pinned baseline function matches the recorded 2ac588cb source digest", async () => {
  const source = await readFile(new URL("./fixtures/room-study-task-ports-2ac588cb.ts", import.meta.url), "utf8");
  const body = source.slice(source.indexOf("export function studyTaskPorts("));
  assert.equal(createHash("sha256").update(body).digest("hex"), "58c12ce2405bf8221e6182bbb29f9a3ba643dc9bda74f005f960b1f6190e9d0f");
  assert.match(source, /const ROUND_STEP_WAIT_MS = 30_000, ROUND_SERVICE_CALL_MS = 10_000, POLL_MS = 2000;/);
  assert.match(source, /const INLINE_RUN_MS = 12 \* 60_000 \+ 30_000, STREAM_CLAIM_GRACE_MS = 1500, FOLLOW_POLL_MS = 1000;/);
});

test("exhausted unknown notice and dismiss control disappear through real late terminal frames and hello replay", async () => {
  for (const mode of ["success", "failed", "empty", "hello", "hello-failed", "hello-fetch"] as const) {
    const dom = await roomViewDom();
    try {
      await dom.React.act(async () => { dom.socket.open(); });
      assert.equal(dom.view.find('[role="log"]').textContent?.includes("The answer"), false);
      const f = await fixture(); await f.run();
      const notification = f.notification();
      for (const _ of ROOM_AI_RECOVERY_DELAYS_MS) { f.atAlarm(); await f.run(); }
      await f.run();
      let state = initialRoomState();
      const deliver = async (frames: any[]) => { for (const frame of frames) { state = applyFrame(state, frame); await dom.React.act(async () => { dom.socket.frame(frame); }); } };
      await deliver(f.frames[0]);
      assert.equal(state.notices.filter(n => n.reason === "ai_pending").length, 1);
      assert.equal(dom.view.findAll(".msc-teammates-foot .msc-teammates-status button").length, 1);
      const pendingText = dom.view.find(".msc-teammates-foot .msc-teammates-status").textContent;
      assert.ok(pendingText);
      const before = f.frames[0].length;
      if (mode === "hello" || mode === "hello-failed") dom.socket.close();
      await f.db.finish((mode === "failed" || mode === "hello-failed") ? "failed" : "succeeded", false, mode === "empty" ? { statusCode: 200, body: '{"content":[]}' } : answer);
      if (mode === "hello-fetch") {
        const replay: any[] = [];
        await f.core().message({ identity: { userId: OWNER, nickname: "Host", role: "host" }, send: text => replay.push(JSON.parse(text)), close: () => {} }, '{"type":"hello","after":0}');
        await deliver(replay);
        assert.equal(state.notices.filter(n => n.reason === "ai_pending").length, 1, "hello retains unresolved unknown before its single fetch");
      } else { await f.core().taskFinished(notification); await f.core().taskFinished(notification); }
      await f.run();
      const terminal = f.frames[0].slice(before);
      if (mode === "hello" || mode === "hello-failed") {
        await dom.React.act(async () => { dom.socket.open(); });
        const replay: any[] = [];
        await f.core().message({ identity: { userId: OWNER, nickname: "Host", role: "host" }, send: text => replay.push(JSON.parse(text)), close: () => {} }, '{"type":"hello","after":0}');
        await deliver(replay);
      } else { await deliver(terminal); await deliver(terminal); }
      assert.equal(state.notices.filter(n => n.reason === "ai_pending").length, 0, mode);
      assert.equal(dom.view.findAll(".msc-teammates-foot .msc-teammates-status").some(node => node.textContent === pendingText), false, "unknown notice text and its dismiss control disappear");
      assert.equal(dom.view.findAll(".msc-room-thinking").length, 0);
      if (mode === "success" || mode === "hello" || mode === "hello-fetch") {
        assert.equal(dom.view.findAll(".msc-teammates-foot .msc-teammates-status button").length, 0, "unknown dismiss control removed");
        assert.equal(state.messages.filter(m => m.kind === "ai").length, 1);
        assert.equal(dom.view.find('[role="log"]').textContent?.split("The answer").length, 2, "answer visible exactly once");
      }
      if (mode === "hello-failed") assert.equal(dom.view.findAll(".msc-teammates-foot .msc-teammates-status button").length, 0, "missed no-body terminal is cleared by authoritative snapshot");
    } finally { await dom.restore(); }
  }
});


test("turn fences keep another pending notice and the same speaker's newer thinking through live and backfill results", () => {
  let state = initialRoomState();
  state = applyFrame(state, { type: "notice", reason: "ai_pending", speaker: "teacher", turnId: "old" });
  state = applyFrame(state, { type: "notice", reason: "ai_pending", speaker: "teacher", turnId: "other" });
  state = applyFrame(state, { type: "notice", reason: "ai_pending", speaker: "teacher", turnId: "old" });
  assert.equal(state.notices.length, 2, "duplicate pending frames are idempotent");
  state = applyFrame(state, { type: "ai", speaker: "teacher", ownerId: OWNER, turnId: "new" });
  const message = { seq: 1, id: "one", at: "now", kind: "ai" as const, speaker: "teacher", ownerId: OWNER, ownerNickname: "Host", name: "Teacher", text: "answer", turnId: "old" };
  for (const frame of [{ type: "message" as const, message }, { type: "messages" as const, messages: [message], more: false }, { type: "ai_finished" as const, turnId: "old" }]) state = applyFrame(state, frame);
  assert.deepEqual(state.notices.map(n => n.turnId), ["other"]);
  assert.equal(state.thinking?.turnId, "new");
  assert.equal(state.messages.length, 1);
  state = applyFrame(state, { type: "ai_pending_snapshot", turnIds: ["other"] });
  assert.deepEqual(state.notices.map(n => n.turnId), ["other"]);
  state = applyFrame(state, { type: "ai_pending_snapshot", turnIds: [] });
  assert.equal(state.notices.length, 0, "offline missed terminal with no body is reconciled by hello snapshot");
  assert.equal(state.thinking?.turnId, "new");
});

/** Each clearing path starts from the same pending state, so one path cannot mask another. */
function pendingOldAndOther() {
  let state = initialRoomState();
  state = applyFrame(state, { type: "notice", reason: "ai_pending", speaker: "teacher", turnId: "old" });
  state = applyFrame(state, { type: "notice", reason: "ai_pending", speaker: "teacher", turnId: "other" });
  return applyFrame(state, { type: "ai", speaker: "teacher", ownerId: OWNER, turnId: "new" });
}
const oldAnswer = { seq: 1, id: "one", at: "now", kind: "ai" as const, speaker: "teacher", ownerId: OWNER, ownerNickname: "Host", name: "Teacher", text: "answer", turnId: "old" };
const clearingPaths = [
  { name: "live message", frame: { type: "message" as const, message: oldAnswer }, messages: 1 },
  { name: "backfill messages", frame: { type: "messages" as const, messages: [oldAnswer], more: false }, messages: 1 },
  { name: "ai_finished", frame: { type: "ai_finished" as const, turnId: "old" }, messages: 0 },
  { name: "hello snapshot", frame: { type: "ai_pending_snapshot" as const, turnIds: ["other"] }, messages: 0 },
];
for (const path of clearingPaths) test(`clearing path alone removes only its turn's unknown notice: ${path.name}`, () => {
  const before = pendingOldAndOther();
  assert.deepEqual(before.notices.map(n => n.turnId), ["old", "other"]);
  const after = applyFrame(before, path.frame);
  assert.deepEqual(after.notices.map(n => n.turnId), ["other"]);
  assert.equal(after.thinking?.turnId, "new");
  assert.equal(after.messages.length, path.messages);
});
