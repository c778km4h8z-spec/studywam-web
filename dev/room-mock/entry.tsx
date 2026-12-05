import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { multiplayerCopy } from "../../src/copy/multiplayer.ts";
import { roomMockCopy as copy } from "../../src/copy/roomMock.ts";
import { MockRoomService, OWNER, ROOM, type Scenario } from "./service.ts";
import { installMockNetwork } from "./network.ts";
import "../../src/teammates/teammates.css";
import "../../src/theme.css";
import "./page.css";
if (!import.meta.env.DEV || import.meta.env.MODE !== "room-mock") throw new Error("room_mock_dev_only");
document.title = copy.title;
const cast = { title: copy.room, hostId: OWNER, teacher: { id: "teacher" as const, role: "teacher" as const, name: copy.teacher, personality: "", speakingStyle: "", teachingStyle: "" }, members: [{ userId: OWNER, nickname: copy.host, role: "host" as const, teammates: [] }] };
let update = () => {};
let service = new MockRoomService(cast, copy.answer, () => update());
let RoomView: typeof import("../../src/multiplayer/RoomView.tsx").default;
try {
  await service.init(); installMockNetwork(service);
  // Network denial is installed before loading the real view and its entire dependency graph.
  RoomView = (await import("../../src/multiplayer/RoomView.tsx")).default;
} catch (cause) { document.getElementById("root")!.textContent = copy.error; throw cause; }
class Boundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <p role="alert">{copy.error}</p> : this.props.children; }
}
const scenarios: Scenario[] = ["normal", "reconnect", "duplicate", "late", "late-read-once", "late-read-exhaust"];
const expected = { normal: copy.normalExpected, reconnect: copy.reconnectExpected, duplicate: copy.duplicateExpected, late: copy.lateExpected, "late-read-once": copy.onceExpected, "late-read-exhaust": copy.exhaustExpected };
function App() {
  const [manual, setManual] = useState(true);
  const [ui, setUi] = useState({ thinking: false, unknown: false });
  const [error, setError] = useState(false);
  const [, render] = useState(0), [generation, setGeneration] = useState(0), [scenario, setScenario] = useState<Scenario | null>(null), [started, setStarted] = useState(0);
  update = () => render(value => value + 1);
  useEffect(() => { const timer = setInterval(() => {
    const visible = (node: Element) => node.getClientRects().length > 0;
    const thinking = [...document.querySelectorAll(".mock-room .msc-room-thinking")].some(visible);
    const unknown = [...document.querySelectorAll(".mock-room .msc-teammates-status")].some(node => visible(node) && node.textContent?.includes(multiplayerCopy.noticePending(copy.teacher)));
    setUi(previous => previous.thinking === thinking && previous.unknown === unknown ? previous : { thinking, unknown }); update();
  }, 100); return () => clearInterval(timer); }, []);
  const start = async (kind: Scenario) => {
    setError(false); service.dispose(); service = new MockRoomService(cast, copy.answer, () => update(), 60, undefined, manual); await service.init(); installMockNetwork(service);
    setScenario(kind); setGeneration(value => value + 1); setStarted(Date.now());
    if (!manual) service.later(100, () => { void service.enqueue(() => service.run(kind, copy.question)).catch(() => setError(true)); });
  };
  const act = (action: () => Promise<unknown> | void) => { void service.enqueue(async () => { await action(); }).catch(() => setError(true)); };
  return <main><header><h1>{copy.title}</h1><p>{copy.warning}</p><label><input type="checkbox" checked={manual} onChange={event => setManual(event.target.checked)} />{manual ? copy.manual : copy.automatic}</label><nav>{scenarios.map(kind => <button key={kind} onClick={() => void start(kind).catch(() => setError(true))}>{copy[kind]}</button>)}</nav>
    {service.manual && scenario && <nav>
      <button disabled={service.stage !== "idle" || !service.sockets.size} onClick={() => act(() => service.sendQuestion(copy.question))}>{copy.send}</button>
      <button disabled={!service.canStep} onClick={() => act(() => service.step())}>{copy.step}</button>
      <button disabled={service.status !== "running"} onClick={() => act(() => service.complete())}>{copy.complete}</button>
      <button disabled={service.status !== "succeeded"} onClick={() => act(async () => { service.injectLateReadFailure(scenario); await service.notify(scenario === "duplicate" ? 3 : 1); })}>{copy.notify}</button>
      <button onClick={() => act(() => service.disconnect())}>{copy.disconnect}</button>
      <button onClick={() => act(() => service.reconnect())}>{copy.reconnectNow}</button>
      <button onClick={() => act(() => service.hello())}>{copy.hello}</button>
    </nav>}
    <p>{copy.telemetry(copy.stages[service.stage], service.canStep, ui.thinking, ui.unknown)}</p>
    {error && <p role="alert">{copy.error}</p>}<p>{copy.expected}: {scenario ? service.manual ? copy.manualExpected : expected[scenario] : copy.idle}</p>
    <p role="status">{copy.stats(service.reads, service.status, service.notifications, [...service.sockets].filter(socket => socket.readyState === 1).length)} {started ? copy.progress((Date.now() - started) / 1000) : ""}</p></header>
    <section className="mock-room"><RoomView key={generation} roomId={ROOM} ownerId={OWNER} auth={{ accessToken: "offline-mock" }} remember={false} onBack={() => setScenario(null)} onLeft={() => setScenario(null)} /></section>
  </main>;
}
createRoot(document.getElementById("root")!).render(<Boundary><App /></Boundary>);
