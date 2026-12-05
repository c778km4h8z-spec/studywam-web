/** This fixture has no production mode, remote bind or production entry. */
export function assertRoomMockDev(command: string, mode: string) {
  if (command !== "serve" || mode !== "room-mock") throw new Error("room_mock_dev_only");
}
export function isMockEndpoint(input: string, origin: string) {
  try { const url = new URL(input, origin); return url.origin === origin && url.pathname === "/api/multiplayer-rooms"; } catch { return false; }
}
