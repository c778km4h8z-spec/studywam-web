import { parseServerFrame, type ClientFrame, type ServerFrame } from "../../shared/multiplayerProtocol.ts";

/** A room's live connection: asks for a fresh one-time ticket, opens the WebSocket, asks for what it missed (hello with
 * the last sequence number it has), keeps the line alive, and reconnects with a growing pause when the line drops.
 * Closing codes from the room (removed, expired) end it for good. */

export type SocketLike = { readyState: number; send(data: string): void; close(code?: number): void;
  onopen: (() => void) | null; onmessage: ((event: { data: unknown }) => void) | null; onclose: ((event: { code: number }) => void) | null; onerror: (() => void) | null };
export type ConnectionOptions = {
  ticket: () => Promise<{ socket: string }>;
  latest: () => number;
  onFrame: (frame: ServerFrame) => void;
  onStatus: (status: "connecting" | "open" | "reconnecting" | "removed") => void;
  openSocket?: (url: string) => SocketLike;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
  /** Visibility/BFCache recovery is injectable so a silent, still-OPEN socket can be tested. */
  subscribeWake?: (wake: () => void) => () => void;
};
/** The room closes a member's socket with these when they are removed or the room is gone: no reconnecting then. */
const FINAL_CODES = new Set([4003, 4004]);
export const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10_000, 20_000];
const PING_MS = 25_000;

export function socketUrl(path: string, location: { protocol: string; host: string } = window.location): string {
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${path}`;
}

/** Mobile browsers may resume a frozen page without a WebSocket close event. */
export function subscribeRoomWake(wake: () => void): () => void {
  if (typeof window === "undefined" || typeof document === "undefined" || !window.addEventListener) return () => {};
  const visible = () => { if (document.visibilityState === "visible") wake(); };
  const restored = (event: PageTransitionEvent) => { if (event.persisted) wake(); };
  document.addEventListener("visibilitychange", visible);
  window.addEventListener("pageshow", restored);
  return () => { document.removeEventListener("visibilitychange", visible); window.removeEventListener("pageshow", restored); };
}

export class RoomConnection {
  private socket: SocketLike | null = null;
  private attempts = 0;
  private stopped = false;
  private timer: unknown = null;
  private ping: unknown = null;
  private options: ConnectionOptions;
  private generation = 0;
  private unsubscribeWake: () => void;
  constructor(options: ConnectionOptions) {
    this.options = options;
    this.unsubscribeWake = (options.subscribeWake || subscribeRoomWake)(() => {
      if (!this.stopped) void this.start();
    });
  }
  private set(callback: () => void, ms: number) { return (this.options.setTimer || ((fn, delay) => setTimeout(fn, delay)))(callback, ms); }
  private clear(timer: unknown) { if (timer) (this.options.clearTimer || (value => clearTimeout(value as ReturnType<typeof setTimeout>)))(timer); }

  async start(): Promise<void> {
    if (this.stopped) return;
    const generation = ++this.generation;
    this.clear(this.timer); this.clear(this.ping);
    const previous = this.socket; this.socket = null;
    try { previous?.close(1000); } catch { /* frozen sockets may already be gone */ }
    this.options.onStatus(this.attempts || previous ? "reconnecting" : "connecting");
    let url: string;
    try { url = socketUrl((await this.options.ticket()).socket); }
    catch (error) {
      if (this.stopped || generation !== this.generation) return;
      // Not a member any more (or the room is gone): stop; anything else is retried like a dropped line.
      if ([403, 404].includes((error as { status?: number }).status ?? 0)) { this.stop(); this.options.onStatus("removed"); return; }
      return this.retry();
    }
    if (this.stopped || generation !== this.generation) return;
    const socket = (this.options.openSocket || (address => new WebSocket(address) as unknown as SocketLike))(url);
    this.socket = socket;
    socket.onopen = () => {
      if (this.socket !== socket || this.stopped) return;
      this.attempts = 0;
      this.options.onStatus("open");
      this.send({ type: "hello", after: this.options.latest() });
      this.clear(this.ping);
      const keepAlive = () => {
        if (this.stopped || this.socket !== socket) return;
        this.send({ type: "ping" }); this.ping = this.set(keepAlive, PING_MS);
      };
      this.ping = this.set(keepAlive, PING_MS);
    };
    socket.onmessage = event => {
      if (this.socket !== socket || this.stopped) return;
      const frame = parseServerFrame(event.data); if (frame) this.options.onFrame(frame);
    };
    socket.onclose = event => {
      if (this.socket !== socket || this.stopped) return;
      this.clear(this.ping);
      this.socket = null;
      if (FINAL_CODES.has(event.code)) { this.stop(); this.options.onStatus("removed"); return; }
      void this.retry();
    };
    socket.onerror = () => { /* onclose follows */ };
  }
  private retry(): void {
    if (this.stopped) return;
    const delay = RECONNECT_DELAYS_MS[Math.min(this.attempts, RECONNECT_DELAYS_MS.length - 1)];
    this.attempts++;
    this.options.onStatus("reconnecting");
    this.clear(this.timer);
    this.timer = this.set(() => void this.start(), delay);
  }
  /** False when the line is down: the caller keeps the message and it goes out (same clientId) after reconnecting. */
  send(frame: ClientFrame): boolean {
    if (!this.socket || this.socket.readyState !== 1) return false;
    try { this.socket.send(JSON.stringify(frame)); return true; } catch { return false; }
  }
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.generation++;
    this.unsubscribeWake();
    this.clear(this.timer); this.clear(this.ping);
    const socket = this.socket; this.socket = null;
    try { socket?.close(1000); } catch { /* already closed */ }
  }
}
