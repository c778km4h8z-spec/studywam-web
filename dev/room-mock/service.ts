import { TransientStudyTaskError } from "../../cloudflare/api/teammates/studyTaskTransient.ts";
import { RoomCore, type RoomAiPorts, type RoomSocket, type RoomStorage } from "../../cloudflare/api/multiplayer/roomCore.ts";
import type { RoomAiNotificationTarget } from "../../cloudflare/api/multiplayer/roomAiNotification.ts";
import type { RoomCast } from "../../shared/multiplayerRound.ts";
import type { ReplyResponse } from "../../shared/teammateRoundSteps.ts";
export const ROOM = "11111111-1111-4111-8111-111111111111";
export const OWNER = "22222222-2222-4222-8222-222222222222";
export type Scenario = "normal" | "reconnect" | "duplicate" | "late" | "late-read-once" | "late-read-exhaust";
export type MockStage = "idle" | "sent" | "checking" | "exhausted" | "completed" | "notified" | "retry" | "hello" | "delivered" | "delivery-exhausted";
const isAiMessage = (value: unknown): boolean => typeof value === "object" && value !== null && "kind" in value && value.kind === "ai";
type Task = { target: RoomAiNotificationTarget; response: ReplyResponse | null };
/** In-memory boundary only: all orchestration, validation, numbering and backfill remain in RoomCore. */
export class MockRoomService {
  readonly data = new Map<string, unknown>();
  readonly sockets = new Set<MockSocket>();
  readonly core: RoomCore;
  readonly ai: RoomAiPorts;
  reads = 0; notifications = 0; status = "idle";
  stage: MockStage = "idle";
  alarmAt: number | undefined;
  private manualNow = Date.now();
  private readFailures = 0;
  private tasks = new Map<string, Task>();
  private alarmTimer: ReturnType<typeof setTimeout> | undefined;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private chain: Promise<unknown> = Promise.resolve();
  private stopped = false;
  private start = Date.now();
  private clock: () => number;
  readonly manual: boolean;
  readonly cast: RoomCast; readonly answer: string; readonly changed: () => void; readonly scale: number;
  constructor(cast: RoomCast, answer: string, changed: () => void = () => {}, scale = 60, now?: () => number, manual = false) {
    this.manual = manual; this.cast = cast; this.answer = answer; this.changed = changed; this.scale = scale;
    this.clock = manual ? () => this.manualNow : now ?? (() => this.start + (Date.now() - this.start) * scale);
    const storage: RoomStorage = {
      get: async <T,>(key: string) => structuredClone(this.data.get(key)) as T | undefined,
      put: async (key, value) => { this.data.set(key, structuredClone(value)); }, delete: async key => this.data.delete(key), deleteAll: async () => this.data.clear(),
      list: async <T,>({ prefix, startAfter, limit = Infinity }: { prefix: string; startAfter?: string; limit?: number }) => new Map([...this.data].filter(([key]) => key.startsWith(prefix) && (!startAfter || key > startAfter)).sort(([a], [b]) => a.localeCompare(b)).slice(0, limit) as [string, T][]),
      setAlarm: async at => { if (this.stopped) return; this.alarmAt = at; if (this.manual) { this.changed(); return; } clearTimeout(this.alarmTimer); this.alarmTimer = setTimeout(() => { void this.enqueue(() => this.core.alarm(this.ai)); }, Math.min(2_147_483_647, Math.max(0, (at - this.clock()) / scale))); },
    };
    this.core = new RoomCore(storage, () => [...this.sockets].filter(socket => socket.readyState === 1).map(socket => socket.server), { now: this.clock });
    this.ai = {
      submit: async (_owner, body, target) => { if (!target) throw new Error("mock_target_missing"); this.tasks.set(String(body.jobId), { target, response: null }); this.status = "running"; this.changed(); return { status: "queued" }; },
      waitFor: async (_owner, id) => { this.reads++; this.changed(); if (this.readFailures > 0) { this.readFailures--; throw new TransientStudyTaskError("mock_status_temporarily_unavailable"); } return this.tasks.get(id)?.response ?? null; },
    };
  }
  enqueue<T>(action: () => Promise<T>): Promise<T> {
    const next = this.chain.then(() => { if (this.stopped) throw new Error("mock_disposed"); return action(); });
    this.chain = next.catch(() => {}); return next;
  }
  async init() { await this.core.issueTicket(ROOM, { userId: OWNER, nickname: this.cast.members[0].nickname, role: "host" }, "open", this.cast); }
  later(ms: number, action: () => void) { const timer = setTimeout(() => { this.timers.delete(timer); if (!this.stopped) action(); }, ms); this.timers.add(timer); }
  complete() {
    for (const task of this.tasks.values()) task.response = { statusCode: 200, body: JSON.stringify({ content: [{ type: "text", text: this.answer }] }) };
    this.status = "succeeded"; this.stage = "completed"; this.changed();
  }
  async notify(copies = 1) {
    for (const [id, task] of this.tasks) {
      if (!task.response) continue;
      for (let i = 0; i < copies; i++) { this.notifications++; await this.core.taskFinished({ ...task.target, taskId: id, status: "succeeded", version: "succeeded:mock-v1" }); }
    }
    this.stage = "notified"; this.changed();
  }
  async finish(copies = 1) { this.complete(); await this.notify(copies); }
  async sendQuestion(text: string) {
    const socket = [...this.sockets].find(item => item.readyState === 1);
    if (!socket) throw new Error("mock_not_connected");
    await this.core.message(socket.server, JSON.stringify({ type: "say", text, clientId: `mock-${crypto.randomUUID()}` }));
    this.stage = "sent"; this.changed();
  }
  get canStep() { return this.alarmAt !== undefined && this.alarmAt - this.clock() < 86_400_000; }
  disconnect() { for (const socket of this.sockets) { socket.readyState = 3; } this.changed(); }
  async reconnect() { for (const socket of this.sockets) { socket.readyState = 1; await this.core.connected(socket.server); } await this.hello(); }
  async step() {
    if (!this.manual) throw new Error("mock_manual_only");
    if (!this.canStep || this.alarmAt === undefined) return false;
    this.manualNow = Math.max(this.manualNow, this.alarmAt); this.alarmAt = undefined;
    await this.core.alarm(this.ai);
    this.stage = this.deliveryStage();
    this.changed(); return true;
  }
  /** True once RoomCore has stored the AI's answer in the room log; the source of truth, not notification counts. */
  get answerDelivered() { return [...this.data].some(([key, value]) => key.startsWith("msg:") && isAiMessage(value)); }
  private deliveryStage(): MockStage {
    if (this.answerDelivered) return "delivered";
    const archived = [...this.data.keys()].some(key => key.startsWith("late:"));
    if (this.notifications && archived) return this.canStep ? "retry" : "delivery-exhausted";
    return this.reads >= 9 ? "exhausted" : "checking";
  }
  injectLateReadFailure(scenario: Scenario) { this.readFailures = scenario === "late-read-once" ? 1 : scenario === "late-read-exhaust" ? 5 : 0; }
  async hello() {
    this.readFailures = 0;
    const socket = [...this.sockets].find(item => item.readyState === 1);
    if (!socket) throw new Error("mock_not_connected");
    await this.core.message(socket.server, JSON.stringify({ type: "hello", after: 0 }));
    this.stage = "hello"; this.changed();
  }
  async run(scenario: Scenario, text: string) {
    await this.sendQuestion(text);
    await this.core.alarm(this.ai);
    if (scenario === "reconnect") this.later(150, () => { for (const item of this.sockets) item.disconnect(); });
    this.later(scenario.startsWith("late") ? 15_000 : 1000, () => { void this.enqueue(async () => { this.injectLateReadFailure(scenario); await this.finish(scenario === "duplicate" ? 3 : 1); }); });
  }
  dispose() { this.stopped = true; clearTimeout(this.alarmTimer); for (const timer of this.timers) clearTimeout(timer); for (const socket of this.sockets) socket.close(); }
}
export class MockSocket {
  readyState = 0;
  onopen: (() => void) | null = null; onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null; onerror: (() => void) | null = null;
  readonly server: RoomSocket;
  readonly service: MockRoomService;
  constructor(service: MockRoomService) {
    this.service = service;
    this.server = { identity: { userId: OWNER, nickname: service.cast.members[0].nickname, role: "host" },
      send: text => { if (this.readyState === 1) this.onmessage?.({ data: text }); }, close: code => this.disconnect(code) };
    service.sockets.add(this);
    service.later(10, () => { this.readyState = 1; void service.enqueue(async () => { await service.core.connected(this.server); this.onopen?.(); service.changed(); }); });
  }
  send(text: string) { if (this.readyState === 1) void this.service.enqueue(() => this.service.core.message(this.server, text)); }
  close() { this.readyState = 3; this.service.sockets.delete(this); this.service.changed(); }
  disconnect(code = 1006) { this.close(); this.onclose?.({ code }); }
}
