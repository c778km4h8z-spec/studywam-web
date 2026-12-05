// Smoothness acceptance fixture (docs/SMOOTHNESS_PLAN.md S0): synthetic account, durable-reply stream faked in page.
// Local only: no outside requests, no real credential. Served by smooth-app-server.ts; driven by smooth-driver.ts.
import { featuresForPlan } from "../../shared/billing.ts";
import { contentHash, stableJson } from "../../shared/conversationCloud.ts";
import { encodeSseEvent } from "../../shared/sse.ts";
if (location.hostname !== "127.0.0.1") throw new Error("local only");
if (!localStorage.getItem("studywam-locale")) localStorage.setItem("studywam-locale", "zh");
const { saveHistorySession, listHistorySessions } = await import("../../src/localStudyStorage.ts");
const { persistStudyBackupLocalData } = await import("../../src/studyBackup.ts");
const { createAccountStorageAdapter } = await import("../../src/account/localAccountStorage.ts");
Date.prototype.getHours = () => 12;
const owner = "notebooks-local-acceptance";
// Explicit opt-in; the seed marker prevents reload from replacing the pending session.
const inkFixture = new URLSearchParams(location.search).get("smoothInk") === "1";
const heavy = new URLSearchParams(location.search).get("smoothHeavy") === "1";
localStorage.setItem(`msc-cloud-backup-preference-v1:${owner}`, String(heavy));
const seedKey = "smooth-heavy-seeded-v1";
if (heavy && !localStorage.getItem(seedKey)) {
  const stamp = "2026-11-01T12:00:00.000Z";
  const detail = "Synthetic quadratic practice: explain each algebraic step. ".repeat(16);
  persistStudyBackupLocalData({
    entries: Array.from({ length: 400 }, (_, i) => ({
      id: `c5-mistake-${i}`, problem: `Problem ${i}: ${detail}`, subject: "math",
      dateAdded: stamp, updatedAt: stamp, nextReview: "2099-01-01", status: "learning", source: "manual",
    })),
    flashcards: Array.from({ length: 400 }, (_, i) => ({
      id: `c5-card-${i}`, front: `Card ${i}: ${detail}`, back: detail, subject: "math",
      createdAt: stamp, updatedAt: stamp, nextReview: "2099-01-01", status: "learning",
    })),
    customChaptersBySubject: {},
  }, createAccountStorageAdapter(owner));
  for (let i = 0; i < 40; i++) await saveHistorySession({
    id: `c5-history-${i}`, ownerId: owner, historyType: "solve", subject: "math",
    title: `Synthetic history ${i}`, createdAt: stamp, updatedAt: stamp,
    messages: [
      { id: `c5-user-${i}`, role: "user", content: detail, displayText: detail },
      { id: `c5-assistant-${i}`, role: "assistant", content: detail, displayText: detail },
    ],
  });
  localStorage.setItem(seedKey, "1");
}
localStorage.setItem(`studywam-account-v1:${owner}:thinking-mode-v1`, "off");
localStorage.setItem(`studywam-account-v1:${owner}:study-subject`, "math");
// D3 opt-in: real private/group pages with local history; default teacher fixture is unchanged.
const teammateFollow = new URLSearchParams(location.search).get("smoothTeammates") === "1";
if (teammateFollow) {
  const { addRosterMember, addRosterGroup, emptyRoster } = await import("../../shared/teammateRoster.ts");
  const { saveRoster } = await import("../../src/teammates/rosterStorage.ts");
  const { ensureTeammateConversation } = await import("../../src/teammates/teammateConversation.ts");
  const { updateTeammateClassroom } = await import("../../src/localStudyStorage.ts");
  let roster = addRosterMember(emptyRoster(), "D3 Mate", "middle", "female");
  roster = addRosterGroup(roster, "D3 Group", [roster.members[0].id], true);
  saveRoster(owner, roster);
  for (const target of [roster.members[0].id, roster.groups![0].id]) {
    const { sessionId, room } = await ensureTeammateConversation(owner, target, target);
    await updateTeammateClassroom(owner, sessionId, room, current => ({ ...current!, revision: current!.revision + 1,
      messages: Array.from({ length: 8 }, (_, i) => ({ id: `d3-history-${i}`, role: i % 2 ? "assistant" as const : "user" as const,
        text: `History ${i}: ` + "Subtract the same value on each side. ".repeat(12), at: "2026-11-01T12:00:00.000Z",
        ...(i % 2 ? { speaker: roster.members[0].id } : {}) })),
    }));
  }
}
const block = `**第一步：先看已知条件**

题目给出二次函数 $f(x)=ax^2+bx+c$，且过点 $(1,2)$、$(-1,6)$，顶点横坐标为 $x=\\frac{1}{2}$。这里**顶点横坐标**是关键。

1. 由顶点公式 $x=-\\frac{b}{2a}=\\frac{1}{2}$，得到 $b=-a$。
2. 代入 $(1,2)$：$a+b+c=2$，所以 $c=2$。
3. 代入 $(-1,6)$：$a-b+c=6$，即 $2a+2=6$，解得 $a=2$，$b=-2$。

所以 $$f(x)=2x^2-2x+2=2\\left(x-\\frac{1}{2}\\right)^2+\\frac{3}{2}$$

因为 $a=2>0$，开口向上，最小值在顶点处取得：$f\\left(\\frac12\\right)=\\frac32$。

- 别忘了检查 *定义域*。
- 再比较 $\\sqrt{x^2+1}$ 与 $\\int_0^1 t^2\\,dt=\\frac13$。

`;
const longReply = block + block.replace("第一步：先看已知条件", "第二步：再求最小值") + "## 小结\n\n" + block.replace("第一步：先看已知条件", "第三步：最后检查") + "你觉得下一步该怎么做？";
const explainJson = '{"verdict":"你的思路是对的。","correct":["能区分总位移与某一秒内的位移"],"missed":["还需要说明初速度为零这一条件"],"next":"把两段位移分别写出来。","score":{"earned":3,"total":4},"annotations":[]}';
const fx = { requests: [] as any[], chunkMs: 30, chunkChars: 12, streaming: 0, completedReplies: 0, submitAt: 0, heavy, seedCounts: heavy ? { mistakes: JSON.parse(createAccountStorageAdapter(owner).getItem("error-log") || "[]").length, cards: JSON.parse(createAccountStorageAdapter(owner).getItem("flashcards") || "[]").length, history: (await listHistorySessions(owner)).length } : null, cloudRequests: [] as any[], unmocked: [] as string[] };
(window as any).__fx = fx;
const jobs = new Map<string, { text: string; done: boolean }>();
const nativeFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url, location.origin);
  if (url.origin !== location.origin) throw new Error("External requests disabled");
  if (!/^\/(api\/|\.netlify\/)/.test(url.pathname)) return nativeFetch(input, init);
  const path = url.pathname.replace("/.netlify/functions/", "/api/");
  if (path === "/api/ask-claude") {
    const payload = JSON.parse(String(init?.body)); fx.requests.push(payload);
    const explainFirst = payload.mode === "explain" && fx.requests.filter(r => r.mode === "explain").length === 1;
    const text = explainFirst ? explainJson : longReply;
    const encoder = new TextEncoder();
    return new Response(new ReadableStream<Uint8Array>({
      start(channel) {
        const send = (event: string, data: unknown) => channel.enqueue(encoder.encode(encodeSseEvent(event, data)));
        send("start", { requestId: payload.requestKey || "fx" });
        let sent = 0; fx.streaming++;
        const tick = () => {
          if (sent >= text.length) { send("done", { finishReason: "stop" }); channel.close(); fx.streaming--; fx.completedReplies++; return; }
          send("delta", { text: text.slice(sent, sent + fx.chunkChars) }); sent += fx.chunkChars;
          setTimeout(tick, fx.chunkMs);
        };
        setTimeout(tick, 150);
      },
    }), { headers: { "Content-Type": "text/event-stream" } });
  }
  if (path === "/api/study-reply-submit") {
    const payload = JSON.parse(String(init?.body)); fx.requests.push(payload); fx.submitAt = performance.now();
    const explainFirst = payload.mode === "explain" && fx.requests.filter(r => r.mode === "explain").length === 1;
    // Distinct conclusions exercise summary sync on every heavy-account turn.
    jobs.set(payload.jobId, { text: explainFirst ? explainJson : longReply + (heavy ? `\n\nSynthetic reply ${fx.requests.length}.` : ""), done: false });
    return Response.json({ jobId: payload.jobId, status: "queued", transport: "queue" });
  }
  if (path === "/api/study-reply-status") {
    const jobId = url.searchParams.get("jobId") || "", job = jobs.get(jobId);
    if (!job) return Response.json({ reason: "not_found" }, { status: 404 });
    if (!job.done) return Response.json({ jobId, status: "running" });
    return Response.json({ jobId, status: "succeeded", response: { statusCode: 200, body: JSON.stringify({ content: [{ type: "text", text: job.text }] }) } });
  }
  if (path === "/api/study-reply-stream") {
    const jobId = url.searchParams.get("jobId") || "", job = jobs.get(jobId)!;
    const encoder = new TextEncoder(); const text = job.text;
    return new Response(new ReadableStream<Uint8Array>({
      start(channel) {
        const send = (event: string, data: unknown) => channel.enqueue(encoder.encode(encodeSseEvent(event, data)));
        send("start", { requestId: jobId });
        let sent = 0, dead = false; fx.streaming++;
        const tick = () => {
          if (dead) return;
          try { tickInner(); } catch { dead = true; fx.streaming--; }
        };
        const tickInner = () => {
          if (sent >= text.length) { job.done = true; send("done", { finishReason: "stop", result: { content: [{ type: "text", text }] } }); channel.close(); fx.streaming--; fx.completedReplies++; return; }
          send("delta", { text: text.slice(sent, sent + fx.chunkChars) }); sent += fx.chunkChars;
          setTimeout(tick, fx.chunkMs);
        };
        setTimeout(tick, 150);
      },
    }), { headers: { "Content-Type": "text/event-stream" } });
  }
  if (heavy && path === "/api/cloud-backup") {
    const payload = JSON.parse(String(init?.body));
    fx.cloudRequests.push({ path, at: performance.now(), ...payload });
    if (payload.action === "push") return Response.json({
      ok: true, action: "push", received: payload.records.length,
      pushed: payload.records.length, skipped: 0, failed: [], syncedAt: new Date().toISOString(),
    });
    return Response.json({ ok: true, records: [], hasMore: false, syncedAt: new Date().toISOString() });
  }
  // H1 only: exercise the existing 405 inline-image fallback; no remote upload.
  if (inkFixture && path === "/api/conversations" && url.searchParams.has("draftImage")) return new Response(null, { status: 405 });
  if (heavy && path === "/api/conversations") {
    const payload = JSON.parse(String(init?.body));
    fx.cloudRequests.push({ path, at: performance.now(), ...payload });
    const key = `smooth-remote:${payload.conversationId}`;
    if (payload.action === "list") return Response.json({ ok: true, rows: Object.keys(sessionStorage)
      .filter(key => key.startsWith("smooth-remote:"))
      .map(key => JSON.parse(sessionStorage.getItem(key)!).row), nextOffset: null });
    if (payload.action === "teammates_list") return Response.json({ ok: true, rows: [], nextOffset: null });
    if (payload.action === "teammates_get") return Response.json({ ok: true, row: null });
    if (payload.action === "get") return Response.json({ ok: true, ...JSON.parse(sessionStorage.getItem(key) || '{"row":null}') });
    if (payload.action === "put" || payload.action === "teammates_put") {
      const hash = await contentHash(stableJson(payload.document));
      const revision = (payload.expectedRevision || 0) + 1;
      sessionStorage.setItem(key, JSON.stringify({ row: { conversation_id: payload.conversationId, image_mode: payload.document.imageMode, content_hash: hash, revision }, document: payload.document }));
      return Response.json({ ok: true, contentHash: hash, revision });
    }
  }
  if (teammateFollow) {
    if (path === "/api/teammate-rounds") return Response.json({ reason: "local_browser_fallback" }, { status: 503 });
    if (path === "/api/memory") return Response.json({ memories: [], items: [] });
    if (path === "/api/conversations") return Response.json({ ok: true, row: null, rows: [] });
  }
  switch (path) {
    case "/api/multiplayer-rooms": return Response.json({ rooms: [] });
    case "/api/check-usage": return Response.json({ ok: true, allowed: true, planKey: "max", productMode: "subscriptions", features: { ...featuresForPlan("max"), cloudBackup: heavy }, remaining: 1000, quotaLimit: 1000, quotaUsed: 0 });
    case "/api/account-status": return Response.json({ banned: false });
    case "/api/feedback": return Response.json({ ok: true, items: [], feedback: [], unreadCount: 0 });
    case "/api/manual-payment": return Response.json({ ok: true, isAdmin: false, orders: [], order: null });
    case "/api/app-settings": return Response.json({ ok: true, mode: "subscriptions" });
    case "/api/max-gift": return Response.json({ status: "ineligible" });
    case "/api/practice-generation": case "/api/card-generation": return Response.json({ jobs: [] });
    default: fx.unmocked.push(path + " " + (init?.method || "GET") + " " + String(init?.body || "").slice(0, 300)); return Response.json({ error: "Unmocked local API", reason: "not_mocked" }, { status: 404 });
  }
};
if (new URLSearchParams(location.search).get("smoothVisuals") === "1") {
  const { installC3VisualFixture } = await import("./c3-visual-fixture.ts");
  installC3VisualFixture();
}
await import("../../src/main.tsx");
