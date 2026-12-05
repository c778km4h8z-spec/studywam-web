/** C3 opt-in visual data. No production endpoint or socket is contacted. */
import type { RoomView } from "../../shared/multiplayer.ts";
import type { ServerFrame, RoomMessage } from "../../shared/multiplayerProtocol.ts";
import type { LearningMemory } from "../../shared/learningMemory.ts";

export function installC3VisualFixture() {
  if (location.hostname !== "127.0.0.1") throw new Error("local only");
  const owner = "notebooks-local-acceptance", stamp = "2026-11-01T12:00:00.000Z";
  const room: RoomView = { id: "11111111-1111-4111-8111-111111111111", title: "C3 Study room 学习室", status: "open", hostId: owner,
    createdAt: stamp, lastActivityAt: stamp, inviteCode: "ABCDEF",
    teacher: { id: "teacher", role: "teacher", name: "Teacher 老师", personality: "Patient and precise", speakingStyle: "Clear", teachingStyle: "One step at a time" },
    members: [{ userId: owner, nickname: "Alex 小明", role: "host", teammates: [] }, { userId: "c3-guest", nickname: "Sam 小华", role: "member", teammates: [] }] };
  const messages: RoomMessage[] = [
    { seq: 1, id: "c3-human", kind: "human", at: stamp, userId: owner, nickname: "Alex 小明", clientId: "c3-message-001", text: "How do we find the minimum? 这个函数的最小值是多少？" },
    { seq: 2, id: "c3-ai", kind: "ai", at: stamp, speaker: "teacher", name: room.teacher.name, ownerId: owner, ownerNickname: "Alex 小明", text: "**Complete the square 配方法**\n\nFor $f(x)=2(x-1)^2+3$, the minimum is **3**. 因为平方项不小于零。" },
  ];
  const memories: LearningMemory[] = [
    { id: "c3-preference", kind: "preference", subject: null, source: "user", content: "Show an example first. 喜欢先看一个具体例子。", evidence: [], createdAt: stamp, updatedAt: stamp, lastUsedAt: null },
    { id: "c3-math", kind: "misconception", subject: "math", source: "ai", content: "Check the sign when completing the square. 配方时要检查符号。", evidence: [], createdAt: stamp, updatedAt: stamp, lastUsedAt: null },
  ];
  const previousFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.origin);
    if (url.origin !== location.origin) throw new Error("External requests disabled");
    const path = url.pathname.replace("/.netlify/functions/", "/api/");
    if (path === "/api/memory" || path === "/api/memory-review") {
      const body = JSON.parse(String(init?.body || "{}"));
      if (body.action !== "list") throw new Error("C3 memory fixture is read only");
      return Response.json(path === "/api/memory" ? { memories, limit: 1000000, writable: true } : { proposals: [] });
    }
    if (path === "/api/multiplayer-rooms") {
      const body = JSON.parse(String(init?.body || "{}"));
      if (body.action === "ticket") return Response.json({ ticket: "local-only", socket: "/c3-visual-socket" });
      if (body.action) throw new Error("C3 visual fixture is read only");
      if (url.searchParams.has("id")) return Response.json({ room });
      return Response.json({ rooms: [{ id: room.id, title: room.title, status: room.status, role: "host", people: room.members.length, lastActivityAt: stamp }] });
    }
    return previousFetch(input, init);
  };
  // Only the visual room protocol is accepted. This object never opens a real socket.
  Object.defineProperty(window, "WebSocket", { configurable: true, value: class {
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(address: string) {
      const url = new URL(address);
      if (url.host !== location.host || url.pathname !== "/c3-visual-socket") throw new Error("C3 socket denied");
      setTimeout(() => { if (this.readyState === 0) { this.readyState = 1; this.onopen?.(); } }, 0);
    }
    frame(frame: ServerFrame) { this.onmessage?.({ data: JSON.stringify(frame) }); }
    send(raw: string) {
      const value = JSON.parse(raw);
      if (value.type === "hello") {
        this.frame({ type: "welcome", userId: owner, status: "open", latest: 2, online: room.members.map(member => member.userId) });
        this.frame({ type: "messages", messages, more: false });
      } else if (value.type === "ping") this.frame({ type: "pong" });
      else throw new Error("C3 socket is read only");
    }
    close() { this.readyState = 3; }
  } });
}
