import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer, resolveConfig } from "vite";
import roomMockConfig from "../dev/room-mock/vite.config.ts";
import { assertRoomMockDev, isMockEndpoint } from "../dev/room-mock/guard.ts";
import { MockRoomService, OWNER, ROOM } from "../dev/room-mock/service.ts";
import type { RoomSocket } from "../cloudflare/api/multiplayer/roomCore.ts";
const cast = { title: "Mock", hostId: OWNER, teacher: { id: "teacher" as const, role: "teacher" as const, name: "Teacher", personality: "", speakingStyle: "", teachingStyle: "" }, members: [{ userId: OWNER, nickname: "Learner", role: "host" as const, teammates: [] }] };

test("mock config rejects build and ordinary modes and does not expose inherited VITE values", async () => {
  assert.throws(() => assertRoomMockDev("build", "room-mock"), /dev_only/);
  assert.throws(() => assertRoomMockDev("serve", "production"), /dev_only/);
  assert.throws(() => assertRoomMockDev("serve", "development"), /dev_only/);
  assertRoomMockDev("serve", "room-mock");
  await assert.rejects(resolveConfig({ configLoader: "native", configFile: new URL("../dev/room-mock/vite.config.ts", import.meta.url).pathname, mode: "room-mock", envFile: false, logLevel: "silent" }, "build"), /dev_only/);
  process.env.VITE_ROOM_MOCK_SENTINEL = "must-not-be-exposed";
  const fixture = roomMockConfig({ command: "serve", mode: "room-mock" });
  // Keep the real config/boundaries; transformation checks need no optimizer or watchers.
  const server = await createServer({ ...fixture, configFile: false, envFile: false,
    optimizeDeps: { noDiscovery: true, include: [] }, server: { ...fixture.server, middlewareMode: true, watch: null } });
  try {
    assert.equal(server.config.env.VITE_ROOM_MOCK_SENTINEL, undefined);
    assert.equal(server.config.envDir, false);
    assert.equal(server.config.server.watch, null);
    assert.equal(server.config.server.host, "127.0.0.1"); assert.equal(server.config.server.port, 4176); assert.equal(server.config.server.strictPort, true);
    const view = await server.transformRequest("/@fs" + new URL("../src/multiplayer/RoomView.tsx", import.meta.url).pathname);
    assert.ok(view?.code.includes("useRoom"), "the real view is transformed");
    const entry = await server.transformRequest("/entry.tsx"); assert.ok(entry?.code.includes("installMockNetwork"));
    const boundary = await server.pluginContainer.load(new URL("../cloudflare/api/jobs/legacy-runtime.ts", import.meta.url).pathname);
    assert.ok(JSON.stringify(boundary).includes("room_mock_server_boundary"));
  } finally { delete process.env.VITE_ROOM_MOCK_SENTINEL; await server.close(); }
  for (const path of ["../index.html", "../vite.config.js", "../src/main.tsx"]) {
    assert.doesNotMatch(await readFile(new URL(path, import.meta.url), "utf8"), /room-mock|roomMock/);
  }
});

test("mock fetch allowlist rejects production, arbitrary local paths and misleading URLs", () => {
  assert.equal(isMockEndpoint("/api/multiplayer-rooms?id=one", "http://127.0.0.1:4176"), true);
  for (const url of ["https://studywam.com/api/multiplayer-rooms", "https://provider.example/api/multiplayer-rooms", "/api/study-jobs", "http://127.0.0.1:4176.evil.test/api/multiplayer-rooms"]) assert.equal(isMockEndpoint(url, "http://127.0.0.1:4176"), false);
});

for (const scenario of ["normal", "reconnect", "duplicate", "late"] as const) test(`memory service uses real room delivery: ${scenario}`, async () => {
  let now = Date.parse("2026-11-07T00:00:00Z");
  const service = new MockRoomService(cast, "Offline answer", () => {}, 1, () => now);
  const frames: any[] = [];
  const socket: RoomSocket = { identity: { userId: OWNER, nickname: "Learner", role: "host" }, send: text => frames.push(JSON.parse(text)), close: () => {} };
  // A platform socket boundary is enough here; the page itself uses MockSocket + real RoomConnection.
  const live = { readyState: 1, server: socket, close() { this.readyState = 3; } };
  service.sockets.add(live as any);
  try {
    await service.init();
    await service.core.message(socket, JSON.stringify({ type: "say", clientId: "mock-test-question", text: "@Teacher help" }));
    await service.core.alarm(service.ai);
    if (scenario === "late") for (const delay of [5000, 10000, 20000, 40000, 80000, 160000, 240000, 240000]) { now += delay; await service.core.alarm(service.ai); }
    assert.equal(service.reads, scenario === "late" ? 9 : 1);
    if (scenario === "late") {
      assert.ok(frames.some(frame => frame.reason === "ai_pending"));
      await service.core.alarm(service.ai); assert.equal(service.reads, 9);
      assert.equal(service.status, "running");
    }
    if (scenario === "reconnect") live.readyState = 3;
    await service.finish(scenario === "duplicate" ? 3 : 1); await service.core.alarm(service.ai);
    assert.equal(service.notifications, scenario === "duplicate" ? 3 : 1);
    if (scenario === "reconnect") {
      assert.equal(frames.filter(frame => frame.type === "message" && frame.message.kind === "ai").length, 0);
      live.readyState = 1; await service.core.message(socket, JSON.stringify({ type: "hello", after: 1 }));
      assert.equal(frames.filter(frame => frame.type === "messages").flatMap(frame => frame.messages).filter(message => message.kind === "ai").length, 1);
    } else assert.equal(frames.filter(frame => frame.type === "message" && frame.message.kind === "ai").length, 1);
    assert.equal([...service.data.keys()].filter(key => key.startsWith("late:")).length, 0);
  } finally { service.dispose(); }
});

for (const scenario of ["late", "late-read-once", "late-read-exhaust"] as const) test(`manual stages remain frozen and use real delivery recovery: ${scenario}`, async () => {
  const service = new MockRoomService(cast, "Offline answer", () => {}, 60, undefined, true);
  const frames: any[] = [];
  const socket: RoomSocket = { identity: { userId: OWNER, nickname: "Learner", role: "host" }, send: text => frames.push(JSON.parse(text)), close() {} };
  const live = { readyState: 1, server: socket, close() { this.readyState = 3; } };
  service.sockets.add(live as any);
  try {
    await service.init(); await service.sendQuestion("@Teacher help");
    assert.equal(service.reads, 0);
    await new Promise(resolve => setTimeout(resolve, 25)); assert.equal(service.reads, 0);
    for (let i = 0; i < 9; i++) { await service.step(); assert.equal(service.reads, i + 1); }
    assert.ok(frames.some(frame => frame.reason === "ai_pending"));
    // A turn-cleanup alarm may still be queued; never advance to room self-expiry.
    while (service.canStep) await service.step();
    assert.equal(await service.step(), false); assert.equal(service.reads, 9);
    service.complete(); assert.equal(service.notifications, 0); assert.equal(service.reads, 9);
    service.injectLateReadFailure(scenario); await service.notify();
    assert.equal(service.notifications, 1); assert.equal(service.reads, 9);
    await service.step(); assert.equal(service.reads, 10);
    if (scenario === "late-read-once") { assert.equal(frames.filter(frame => frame.type === "message" && frame.message.kind === "ai").length, 0); await service.step(); assert.equal(service.reads, 11); }
    if (scenario === "late-read-exhaust") {
      for (let i = 0; i < 4; i++) await service.step();
      assert.equal(service.reads, 14); assert.equal(service.canStep, false);
      assert.equal(frames.filter(frame => frame.type === "message" && frame.message.kind === "ai").length, 0);
      await service.hello(); assert.equal(service.reads, 14); await service.step(); assert.equal(service.reads, 15);
    }
    assert.equal(frames.filter(frame => frame.type === "message" && frame.message.kind === "ai").length, 1);
    while (service.canStep) await service.step();
    assert.equal(await service.step(), false); assert.ok(service.data.has("meta"));
  } finally { service.dispose(); }
});

test("manual disconnect holds delivery until explicit resume and hello", async () => {
  const service = new MockRoomService(cast, "Offline answer", () => {}, 60, undefined, true);
  const frames: any[] = [];
  const socket: RoomSocket = { identity: { userId: OWNER, nickname: "Learner", role: "host" }, send: text => { if (live.readyState === 1) frames.push(JSON.parse(text)); }, close() {} };
  const live = { readyState: 1, server: socket, close() { this.readyState = 3; } };
  service.sockets.add(live as any);
  try {
    await service.init(); await service.sendQuestion("@Teacher help"); await service.step(); service.disconnect();
    service.complete(); await service.notify(); await service.step();
    assert.equal(frames.filter(frame => frame.type === "message" && frame.message.kind === "ai").length, 0);
    await service.reconnect();
    assert.equal(frames.filter(frame => frame.type === "messages").flatMap(frame => frame.messages).filter(message => message.kind === "ai").length, 1);
  } finally { service.dispose(); }
});

test("manual stage reports delivered from the room log when a check finds the result without a notification", async () => {
  const service = new MockRoomService(cast, "Offline answer", () => {}, 60, undefined, true);
  const frames: any[] = [];
  const socket: RoomSocket = { identity: { userId: OWNER, nickname: "Learner", role: "host" }, send: text => frames.push(JSON.parse(text)), close() {} };
  service.sockets.add({ readyState: 1, server: socket, close() {} } as any);
  try {
    await service.init(); await service.sendQuestion("@Teacher help");
    await service.step();
    assert.equal(service.stage, "checking"); assert.equal(service.answerDelivered, false);
    service.complete(); assert.equal(service.notifications, 0);
    await service.step();
    assert.equal(service.notifications, 0);
    assert.equal(frames.filter(frame => frame.type === "message" && frame.message.kind === "ai").length, 1);
    assert.equal(service.answerDelivered, true);
    assert.equal(service.stage, "delivered");
  } finally { service.dispose(); }
});
