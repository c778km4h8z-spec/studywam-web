// Extend the established full-app fixture only for the existing feedback read.
// All API responses and identities remain synthetic on the dedicated local origin.
if (location.hostname !== "127.0.0.1" || location.port !== "5197") throw new Error("Local acceptance origin required");
const nativeFetch = window.fetch.bind(window);
let transport: typeof fetch = nativeFetch;
const requests: string[] = [];
const fixture = { requests, feedbackSubmissions: 0, externalBlocked: 0 };
(window as unknown as { fixtureHelp: typeof fixture }).fixtureHelp = fixture;
const guardedFetch: typeof fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.origin);
  if (url.origin !== location.origin) { fixture.externalBlocked++; throw new Error("External requests disabled in help acceptance fixture"); }
  if (!url.pathname.startsWith("/api/")) return nativeFetch(input, init);
  requests.push(url.pathname);
  if (url.pathname === "/api/community") {
    const body = JSON.parse(String(init?.body || "{}"));
    if (body.action !== "mine") { fixture.feedbackSubmissions++; throw new Error("Feedback writes disabled in acceptance fixture"); }
    return Response.json({ ok: true, items: [], unreadCount: 0 });
  }
  return transport(input, init);
};
Object.defineProperty(window, "fetch", { configurable: true, get: () => guardedFetch, set: (next: typeof fetch) => { transport = next; } });
await import("./a4-app-bootstrap.ts");
export {};
