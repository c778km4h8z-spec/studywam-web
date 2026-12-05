import { isMockEndpoint } from "./guard.ts";
import { MockRoomService, MockSocket } from "./service.ts";
/** Do not retain references to the real fetch or WebSocket. Unexpected calls fail closed. */
export function installMockNetwork(service: MockRoomService) {
  globalThis.fetch = async (input, init) => {
    const address = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!isMockEndpoint(address, location.origin)) throw new Error("room_mock_network_denied");
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (body.action === "ticket") return Response.json({ socket: "/room-mock-socket" });
    if (body.action) throw new Error("room_mock_action_denied");
    return Response.json({ room: { ...service.cast, id: "11111111-1111-4111-8111-111111111111", status: "open", inviteCode: "MOCKONLY" } });
  };
  Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: class {
    constructor(address: string) {
      const url = new URL(address);
      if (url.host !== location.host || url.pathname !== "/room-mock-socket") throw new Error("room_mock_socket_denied");
      return new MockSocket(service);
    }
  } });
  const denied = class { constructor() { throw new Error("room_mock_network_denied"); } };
  Object.defineProperty(globalThis, "XMLHttpRequest", { configurable: true, value: denied });
  Object.defineProperty(globalThis, "EventSource", { configurable: true, value: denied });
  Object.defineProperty(navigator, "sendBeacon", { configurable: true, value: () => false });
}
