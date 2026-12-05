// Real authorization UI; synthetic identity and decline response only, no token issuance.
export {};
if (location.hostname !== "127.0.0.1" || location.port !== "5197") throw new Error("Local acceptance origin required");
const calls: { path: string; approve: boolean }[] = [];
(window as unknown as { f12ReleaseCalls: typeof calls }).f12ReleaseCalls = calls;
const nativeFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.origin);
  if (url.origin === location.origin && url.pathname === "/oauth/authorize") {
    const body = JSON.parse(String(init?.body));
    calls.push({ path: url.pathname, approve: body.approve });
    return Response.json({ error: "Local authorization fixture: no tokens issued" }, { status: 400 });
  }
  return nativeFetch(input, init);
};
await import("./a4-app-bootstrap.ts");
