import assert from "node:assert/strict";
import { studyJobDatabase } from "../support-study-job-db.ts";
import { createStudyJobHandlers } from "../../cloudflare/compat/_lib/study-jobs.ts";
import { RoomCore, type RoomSocket, type RoomStorage } from "../../cloudflare/api/multiplayer/roomCore.ts";
import { studyTaskPorts, roundOwner, cachedAccessDecision } from "../../cloudflare/api/teammates/roundService.ts";
import { studyTaskPorts as pinnedStudyTaskPorts } from "./room-study-task-ports-2ac588cb.ts";
import { consumeAsyncJobMessage } from "../../cloudflare/api/jobs/consumer.ts";
import { notifyRoomAiFinished } from "../../cloudflare/api/multiplayer/roomAiNotification.ts";
import { queueFetch, QUEUE_RUNTIME_SECRET } from "../../cloudflare/api/jobs/legacy-runtime.ts";
import type { AsyncJobMessage } from "../../cloudflare/api/types.ts";

/** Real handler logic; the PostgREST/RPC server, Auth admin transport, Queue/DO transport and model are offline boundaries.
 * RPC behavior is a deterministic double, not proof of live SQL semantics. Model billing/reservation calls are excluded.
 * Keep all other handler reads/writes visible separately: task-status savings are not total backend-cost savings. */
export async function handlerChainCosts(clients: number, mode: "room-inline" | "baseline-inline" | "room-external" | "legacy-poll") {
  const owner = "22222222-2222-4222-8222-222222222222", roomId = "11111111-1111-4111-8111-111111111111";
  let clock = Date.parse("2026-11-07T00:00:00Z"), alarm = 0, modelCalls = 0, authReads = 0;
  const counts = { statusReads: 0, projectionReads: 0, otherTaskReads: 0, inserts: 0, updates: 0, rpc: 0 };
  const db = studyJobDatabase(), rpcNames: string[] = [], frames: any[][] = Array.from({ length: clients }, () => []);
  const client: any = {
    auth: { admin: { getUserById: async () => { authReads++; return { data: { user: { id: owner } }, error: null }; } } },
    from(table: string) {
      const query = db.client.from(table); let operation = "read", fields = "";
      const proxy: any = new Proxy(query, { get(target, key) {
        if (key === "then") return (resolve: any, reject: any) => {
          if (operation === "insert") counts.inserts++;
          else if (operation === "update") counts.updates++;
          else if (fields === "status,updated_at,cancel_requested_at,result_expired_at") counts.projectionReads++;
          else if (fields.startsWith("id,user_id,status,response,created_at,")) counts.statusReads++;
          else counts.otherTaskReads++;
          return target.then(resolve, reject);
        };
        const value = target[key];
        if (typeof value !== "function") return value;
        return (...args: any[]) => {
          if (key === "select") fields = args[0];
          if (key === "insert" || key === "update") operation = String(key);
          const result = value.apply(target, args); return result === target ? proxy : result;
        };
      } });
      return proxy;
    },
    async rpc(name: string, args: any) {
      counts.rpc++; rpcNames.push(name);
      if (name === "study_access_decision") return { data: [{ admission: "billing_skipped" }], error: null };
      return db.client.rpc(name, args);
    },
  };
  const data = new Map<string, any>();
  const storage: RoomStorage = {
    get: async <T,>(key: string) => structuredClone(data.get(key)) as T | undefined,
    put: async (key, value) => { data.set(key, structuredClone(value)); }, delete: async key => data.delete(key), deleteAll: async () => data.clear(),
    list: async <T,>({ prefix, startAfter, limit = Infinity }: { prefix: string; startAfter?: string; limit?: number }) => new Map([...data].filter(([key]) => key.startsWith(prefix) && (!startAfter || key > startAfter)).sort().slice(0, limit)) as Map<string, T>,
    setAlarm: async at => { alarm = at; },
  };
  const sockets: RoomSocket[] = frames.map(received => ({ identity: { userId: owner, nickname: "Host", role: "host" }, send: text => received.push(JSON.parse(text)), close: () => {} }));
  const core = new RoomCore(storage, () => sockets, { now: () => clock });
  const queued: AsyncJobMessage[] = [];
  const env: any = { STUDY_JOBS: { send: async (message: AsyncJobMessage) => queued.push(message) },
    MULTIPLAYER_ROOMS: { idFromName: (id: string) => id, get: () => ({ fetch: async (_url: string, init: RequestInit) => Response.json({ ok: await core.taskFinished(JSON.parse(String(init.body))) }) }) } };
  const inline = mode.endsWith("inline"), isRoom = mode.startsWith("room-");
  let release!: () => void, entered!: () => void;
  const modelEntered = new Promise<void>(resolve => { entered = resolve; });
  const modelGate = new Promise<void>(resolve => { release = resolve; });
  let notification: any;
  const handlers = createStudyJobHandlers({
    getClient: () => client, requireUser: roundOwner(owner), now: () => clock,
    env: { URL: "https://offline.invalid", STUDY_WORKER_SECRET: QUEUE_RUNTIME_SECRET, STUDY_ADMISSION_RPC: "1" },
    accessDecision: cachedAccessDecision(undefined, () => clock),
    fetchImpl: ((url: string, init: RequestInit) => queueFetch(env, notification ? { roomNotification: notification } : {})(url, init)) as any,
    makeAnswer: (options: any) => async () => {
      modelCalls++; entered(); if (!inline) await modelGate;
      await options.requireUser();
      await options.onProviderStarted({ provider: "deepseek", providerModel: "deepseek-flash" });
      const result = { content: [{ type: "text", text: "Handler chain answer" }] };
      await options.onProviderResult({ data: result, provider: "deepseek", providerModel: "deepseek-flash" });
      return { statusCode: 200, body: JSON.stringify(result) };
    },
  } as any);
  let external: Promise<void> | undefined, ack = 0;
  const consume = () => consumeAsyncJobMessage({ body: queued[0], ack: () => { ack++; }, retry: () => { throw new Error("unexpected retry"); } }, env, {
    run: async message => handlers.worker({ httpMethod: "POST", headers: { "x-study-worker-secret": QUEUE_RUNTIME_SECRET }, body: JSON.stringify({ jobId: (message as any).jobId }) }),
    notifyRoom: (e, id, target) => notifyRoomAiFinished(e, id, target, { client }),
  });
  const startExternal = async () => { external = consume(); await modelEntered; };
  const options = { now: () => clock, singleCheck: true, followHeldTask: false,
    pause: async (ms: number) => { clock += ms; if (clock >= Date.parse("2026-11-07T00:00:20Z")) { release(); await external; } },
    handlers: {
      submit: async (event: any) => { const result = await handlers.submit(event); assert.equal(result.statusCode, 202, result.body); if (mode === "legacy-poll") await startExternal(); return result; },
      status: handlers.status,
      ...(mode === "legacy-poll" ? {} : { worker: async (event: any) => {
        if (!inline && !external) await startExternal();
        return handlers.worker(event);
      } }),
    } };
  const ports = isRoom ? studyTaskPorts(env, owner, options) : pinnedStudyTaskPorts(env, owner, mode === "legacy-poll" ? { ...options, singleCheck: false } : options);
  const ai = { submit: async (_owner: string, body: Record<string, unknown>, target: any) => { notification = isRoom ? target : undefined; return ports.submit(body); }, waitFor: (_owner: string, jobId: string) => ports.waitFor(jobId) };
  await core.issueTicket(roomId, sockets[0].identity, "open", { title: "Room", hostId: owner, teacher: { id: "teacher", role: "teacher", name: "Teacher", personality: "", speakingStyle: "", teachingStyle: "" }, members: [{ userId: owner, nickname: "Host", role: "host", teammates: [] }] });
  await core.message(sockets[0], JSON.stringify({ type: "say", clientId: "chain-client-001", text: "@Teacher help" }));
  await core.alarm(ai);
  if (mode === "room-external") {
    clock = alarm; await core.alarm(ai); clock = alarm; await core.alarm(ai);
    clock = Date.parse("2026-11-07T00:00:20Z"); release(); await external; await core.alarm(ai);
  }
  if (inline) await consume();
  assert.equal(modelCalls, 1);
  assert.equal(authReads, 1, "roundOwner authenticates the real handlers through its cache");
  assert.equal(ack, 1, "real queue consumer acknowledges the actual worker result");
  assert.ok(frames.every(received => received.filter(frame => frame.type === "message" && frame.message.kind === "ai").length === 1));
  assert.ok(rpcNames.includes("claim_study_reply_job"));
  assert.ok(rpcNames.includes("persist_study_reply_provider_result"));
  assert.ok(rpcNames.includes("mark_study_reply_billing_finalized"));
  assert.ok(rpcNames.includes("finalize_study_reply_job"));
  return { clients, scenario: mode, ...counts, taskWrites: counts.inserts + counts.updates, rpcNames, modelCalls, authReads };
}
