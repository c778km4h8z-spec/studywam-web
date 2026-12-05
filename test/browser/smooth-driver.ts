/**
 * Smoothness acceptance driver (docs/SMOOTHNESS_PLAN.md S0). Real app, synthetic account and fake durable-reply stream
 * (smooth-app-bootstrap.ts); 390 x 844; no outside requests. Prints one JSON document to stdout.
 *
 *   node --experimental-strip-types test/browser/smooth-app-server.ts build     # once
 *   node --experimental-strip-types test/browser/smooth-app-server.ts preview &  # 127.0.0.1:5291
 *   node --experimental-strip-types test/browser/smooth-driver.ts perf|follow|profile|presend|all
 *
 * Env: SMOOTH_BASE (default http://127.0.0.1:5291), SMOOTH_RUNS (follow runs per case, default 3),
 *      SMOOTH_THROTTLE (follow CPU slowdown, default 4), SMOOTH_THROTTLES (perf, default "1,4"),
 *      SMOOTH_HEAVY (presend synthetic 400 mistakes / 400 cards / 40 sessions; default off),
 *      SMOOTH_HISTORY_TURNS (perf history size, non-negative integer, default 3),
 *      STUDYWAM_PLAYWRIGHT_PATH (playwright entry; otherwise `playwright` from node_modules, then /opt/node-tools).
 *
 * Exit code 1 only when `follow` fails (own message not visible after send, not followed to reply start, history position
 * pulled back while reading) or any long reply is clipped (`.msc-message-fold-body` scrollHeight > clientHeight + 1).
 * `perf`, `profile` and `presend` report timing numbers (they vary by machine); presend also asserts recovery and optional heavy cloud sync.
 *
 * Reference numbers (docs/SMOOTHNESS_PLAN.md section 8, production build, 3 turns of history then the 4th turn, ~1400 chars, 30 formulas):
 *   before S1/S2: no throttle 27 long tasks / 1.7 s, frame p95 67 ms, max 117 ms; 4x throttle 18.3 s, 96 long tasks / 15.8 s, p95 333 ms.
 *   after S1+S2:  no throttle 0 long tasks, p95 17 ms, max 33 ms; 4x throttle 5.4 s, 15 long tasks / 0.9 s, p95 67 ms.
 *   style recalculation (UpdateLayoutTree) over the turn, no throttle: ~2530 ms before, ~107 ms after. KaTeX JS: ~670 ms before, ~20 ms after.
 *   presend (click -> request issued, 4x throttle, empty account): median ~549 ms; no throttle ~63 ms. Reload right after send restores the message.
 */
import { createRequire } from "node:module";

type Any = any;
async function loadChromium(): Promise<Any> {
  const explicit = process.env.STUDYWAM_PLAYWRIGHT_PATH;
  if (explicit) return (await import(explicit)).chromium;
  try { return createRequire(import.meta.url)("playwright").chromium; }
  catch { const fallback: string = "/opt/node-tools/node_modules/playwright-core/index.mjs"; return (await import(fallback)).chromium; }
}

const BASE = process.env.SMOOTH_BASE || "http://127.0.0.1:5291";
const THROTTLES = (process.env.SMOOTH_THROTTLES || "1,4").split(",").map(Number);
const RUNS = Number(process.env.SMOOTH_RUNS || 3);
const FOLLOW_RATE = Number(process.env.SMOOTH_THROTTLE || 4);
const HISTORY_TURNS = Number(process.env.SMOOTH_HISTORY_TURNS ?? 3);
if (!Number.isSafeInteger(HISTORY_TURNS) || HISTORY_TURNS < 0) throw new Error("SMOOTH_HISTORY_TURNS must be a non-negative integer");
const SEND_SEL = ".msc-home-send:visible, .msc-chat-send:visible";
const SCROLL_FIND = "[...document.querySelectorAll('.msc-conversation-scroll')].find(e => e.clientHeight > 0)";

const chromium = await loadChromium();
const browser = await chromium.launch();
const failures: string[] = [];
const errors: string[] = [];

async function open() {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, serviceWorkers: "block" });
  const page = await context.newPage();
  page.on("pageerror", (e: Error) => errors.push(e.message.slice(0, 200)));
  await page.goto(`${BASE}/${process.env.SMOOTH_HEAVY === "1" ? "?smoothHeavy=1" : ""}`, { waitUntil: "load" });
  // A seeded account restores its latest conversation and uses the chat composer.
  await page.waitForSelector(".msc-home-composer textarea, .msc-chat-composer textarea", { timeout: 60_000, state: "attached" });
  await page.waitForTimeout(800);
  await page.getByRole("button", { name: "暂不导入" }).click({ timeout: 800 }).catch(() => {});
  await page.locator("button", { hasText: "老师" }).first().click();
  await page.locator("textarea:visible").first().waitFor({ state: "visible", timeout: 20_000 });
  return { context, page };
}
const send = async (page: Any, text: string) => {
  const before = await page.evaluate(() => (window as Any).__fx.requests.length);
  await page.locator("textarea:visible").first().fill(text); await page.locator(SEND_SEL).first().click();
  await page.waitForFunction((count: number) => (window as Any).__fx.requests.length > count, before, { timeout: 60_000 });
};
const idle = async (page: Any, timeout = 240_000) => {
  await page.waitForFunction(() => { const fx = (window as Any).__fx; return fx.requests.length > 0 && fx.completedReplies === fx.requests.length && fx.streaming === 0 && !document.querySelector(".msc-line-item-pending"); }, null, { timeout });
  await page.waitForTimeout(500);
};
const throttle = async (context: Any, page: Any, rate: number) => { const cdp = await context.newCDPSession(page); await cdp.send("Emulation.setCPUThrottlingRate", { rate }); return cdp; };
const geo = (page: Any) => page.evaluate(`(() => { const s = ${SCROLL_FIND}; return { top: Math.round(s.scrollTop), h: s.scrollHeight, ch: s.clientHeight, fromBottom: Math.round(s.scrollHeight - s.clientHeight - s.scrollTop) }; })()`);
const clipped = (page: Any): Promise<boolean> => page.evaluate(() => [...document.querySelectorAll(".msc-message-fold-body")].some((b) => b.scrollHeight > b.clientHeight + 1));
const wheel = async (page: Any, dy: number) => {
  const c = await page.evaluate(`(() => { const r = ${SCROLL_FIND}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await page.mouse.move(c.x, c.y); await page.mouse.wheel(0, dy); await page.waitForTimeout(400);
};
// Check the send phase, before a growing reply legitimately scrolls the user's message above the viewport.
const ownMessageVisible = async (page: Any, text: string): Promise<Any> => {
  const expression = `((text) => { const s = ${SCROLL_FIND}; const sr = s.getBoundingClientRect(); const w = document.createTreeWalker(s, NodeFilter.SHOW_TEXT); let n, hit = null; while ((n = w.nextNode())) if (n.nodeValue.includes(text)) hit = n.parentElement; if (!hit) return { found: false, visible: false }; const r = hit.getBoundingClientRect(); return { found: true, visible: r.bottom > sr.top && r.top < sr.bottom, offsetFromViewportTop: Math.round(r.top - sr.top) }; })(${JSON.stringify(text)})`;
  try {
    const result = await page.waitForFunction(`(() => { const own = ${expression}; return own.visible ? own : false; })()`, null, { polling: "raf", timeout: 1500 });
    const own = await result.jsonValue(); await result.dispose(); return own;
  } catch (error) {
    if ((error as Error).name !== "TimeoutError") throw error;
    return { ...await page.evaluate(expression), visible: false, timedOut: true };
  }
};
const history = async (page: Any, turns = 3) => {
  const prompts = ["求二次函数的最小值", "为什么 b=-a？", "那 c 呢？"];
  for (let i = 0; i < turns; i++) { await send(page, prompts[i % prompts.length]); await idle(page); }
};

/** Streaming cost after HISTORY_TURNS, at each CPU slowdown.
 * Per-refresh cost = CDP TaskDuration delta / observed reply text updates. This includes all main-thread
 * work in the send-to-idle window (React, JS, style/layout/paint and send/settle overhead), not idle time.
 * It is an amortized browser cost, not a React commit timer; compare identical builds and stream settings.
 */
async function perf() {
  const rows: Any[] = [];
  for (const rate of THROTTLES) {
    const { context, page } = await open();
    await history(page, HISTORY_TURNS);
    const cdp = await throttle(context, page, rate);
    await cdp.send("Performance.enable");
    const before = await cdp.send("Performance.getMetrics");
    await page.evaluate(() => {
      const w = window as Any; const m = (w.__m = { observer: null as MutationObserver | null, frames: [] as number[], long: [] as number[], refreshes: 0, on: true, t0: performance.now() });
      let replyText = "";
      const observer = new MutationObserver(() => {
        const text = document.querySelector("[data-reply-start]")?.textContent || "";
        if (text !== replyText) { replyText = text; m.refreshes++; }
      });
      observer.observe(document.querySelector(".msc-conversation-scroll")!, { subtree: true, childList: true, characterData: true });
      m.observer = observer;
      let last = performance.now();
      const loop = (t: number) => { if (!m.on) return; m.frames.push(t - last); last = t; requestAnimationFrame(loop); };
      requestAnimationFrame(loop);
      try { new PerformanceObserver((l) => { for (const e of l.getEntries()) m.long.push(e.duration); }).observe({ entryTypes: ["longtask"] }); } catch {}
    });
    await send(page, "再讲一遍完整过程"); await idle(page, 180_000);
    const after = await cdp.send("Performance.getMetrics");
    const stats = await page.evaluate(() => {
      const m = (window as Any).__m; m.on = false; m.observer.disconnect(); const f: number[] = m.frames.slice(3); const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
      const sorted = [...f].sort((a, b) => a - b); const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
      return { refreshes: m.refreshes, wallSeconds: +((performance.now() - m.t0) / 1000).toFixed(1), frames: f.length, p50: +q(0.5).toFixed(0), p95: +q(0.95).toFixed(0), max: +sorted[sorted.length - 1].toFixed(0), framesOver50ms: f.filter((x) => x > 50).length, longTasks: m.long.length, longTaskMs: +sum(m.long).toFixed(0), longestTask: +Math.max(0, ...m.long).toFixed(0) };
    });
    const isClipped = await clipped(page);
    if (isClipped) failures.push(`perf@${rate}x: reply clipped`);
    const taskSeconds = (metrics: Any) => metrics.metrics.find((m: Any) => m.name === "TaskDuration").value;
    const mainThreadMs = (taskSeconds(after) - taskSeconds(before)) * 1000;
    if (!stats.refreshes) throw new Error("perf: no reply refreshes observed");
    rows.push({ cpuSlowdown: rate, historyTurns: HISTORY_TURNS, mainThreadMs: +mainThreadMs.toFixed(1), perRefreshMs: +(mainThreadMs / stats.refreshes).toFixed(2), idealStreamSeconds: +(Math.ceil(1400 / 12) * 0.03 + 0.15).toFixed(1), ...stats, clipped: isClipped });
    await context.close();
  }
  return rows;
}

/** Follow-on-send pressure test: 4 cases x RUNS at FOLLOW_RATE x CPU slowdown. */
async function follow() {
  const rows: Any[] = [];
  const state = (page: Any) => page.evaluate(`(() => { const s = ${SCROLL_FIND}; const sr = s.getBoundingClientRect(); const rs = s.querySelector('[data-reply-start]'); return { top: Math.round(s.scrollTop), fromBottom: Math.round(s.scrollHeight - s.clientHeight - s.scrollTop), replyStartOffset: rs ? Math.round(rs.getBoundingClientRect().top - sr.top) : null, jump: !!document.querySelector('.msc-jump-to-latest') }; })()`);
  for (let run = 0; run < RUNS; run++) for (const name of ["restingAtReplyStart", "exactBottom", "bottomMinus150", "readingHistoryThenReply"]) {
    const { context, page } = await open();
    await send(page, "求二次函数的最小值"); await idle(page);
    await throttle(context, page, FOLLOW_RATE);
    if (name === "exactBottom") await wheel(page, 20_000);
    if (name === "bottomMinus150") { await wheel(page, 20_000); await wheel(page, -150); }
    let row: Any;
    if (name === "readingHistoryThenReply") {
      // Send from the bottom, then scroll up while the reply streams: the view must NOT be pulled back.
      await wheel(page, 20_000); await page.evaluate(() => { (window as Any).__fx.chunkMs = 60; });
      await send(page, "第二问"); await page.waitForTimeout(1500); await wheel(page, -600);
      const mid = await state(page); await idle(page); const end = await state(page);
      row = { run, name, mid: mid.top, end: end.top, heldPosition: Math.abs(end.top - mid.top) <= 2, jump: end.jump, clipped: await clipped(page) };
      row.pass = row.heldPosition && !row.clipped;
    } else {
      await send(page, "我发的这条在哪里");
      const own = await ownMessageVisible(page, "我发的这条在哪里");
      await idle(page); const end = await state(page);
      row = { run, name, ownMessageVisible: own.visible, replyStartOffset: end.replyStartOffset, followedToReplyStart: end.replyStartOffset !== null && Math.abs(end.replyStartOffset - 8) <= 3, jump: end.jump, clipped: await clipped(page) };
      row.pass = row.ownMessageVisible && row.followedToReplyStart && !row.clipped;
    }
    if (!row.pass) failures.push(`follow run ${run} ${name}`);
    rows.push(row);
    await context.close();
  }
  return { cpuSlowdown: FOLLOW_RATE, runsPerCase: RUNS, passed: rows.filter((r) => r.pass).length, total: rows.length, rows };
}

/** Where the time goes: CDP profiler (JS self time by chunk) + tracing (style/layout/paint by event name), one turn, no throttle. */
async function profile() {
  const { context, page } = await open();
  await history(page);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Profiler.enable"); await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
  const events: Any[] = [];
  cdp.on("Tracing.dataCollected", (e: Any) => events.push(...e.value));
  await cdp.send("Tracing.start", { categories: "devtools.timeline,disabled-by-default-devtools.timeline", transferMode: "ReportEvents" });
  await cdp.send("Profiler.start");
  await send(page, "再讲一遍完整过程"); await idle(page, 180_000);
  const { profile: prof } = await cdp.send("Profiler.stop");
  const done = new Promise((r) => cdp.once("Tracing.tracingComplete", r)); await cdp.send("Tracing.end"); await done;
  const self = new Map<number, number>();
  prof.samples.forEach((id: number, i: number) => self.set(id, (self.get(id) || 0) + prof.timeDeltas[i]));
  const byChunk: Record<string, number> = {}, byFn: Record<string, number> = {};
  for (const n of prof.nodes) {
    const t = (self.get(n.id) || 0) / 1000; if (!t) continue;
    const chunk = (n.callFrame.url || "(native)").split("/").pop().replace(/-[A-Za-z0-9_]{8}\.js$/, ".js") || "(native)"; const fn = n.callFrame.functionName || "(anon)";
    const key = ["(program)", "(idle)", "(garbage collector)"].includes(fn) ? fn : chunk;
    byChunk[key] = (byChunk[key] || 0) + t; byFn[`${fn} @${chunk}`] = (byFn[`${fn} @${chunk}`] || 0) + t;
  }
  const top = (o: Record<string, number>, n: number) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${Math.round(v)}ms ${k}`);
  const names = ["Layout", "UpdateLayoutTree", "ParseHTML", "Paint", "PrePaint", "Layerize", "Commit", "FunctionCall", "TimerFire", "RunMicrotasks", "FireAnimationFrame", "EventDispatch", "MinorGC", "MajorGC", "V8.GC_SCAVENGER", "ResizeObserver"];
  const trace: Record<string, { ms: number; count: number }> = {};
  for (const e of events) if (e.ph === "X" && names.includes(e.name)) { const t = (trace[e.name] ||= { ms: 0, count: 0 }); t.ms += (e.dur || 0) / 1000; t.count++; }
  for (const t of Object.values(trace)) t.ms = Math.round(t.ms);
  await context.close();
  return { jsSelfByChunk: top(byChunk, 12), topFunctions: top(byFn, 14), traceTotals: trace };
}

/** Click -> request issued (6 sends at 4x CPU slowdown), then reload right after a send: the message must be restorable. */
async function presend() {
  const { context, page } = await open();
  await page.evaluate(() => document.addEventListener("click", (e) => { if ((e.target as Any)?.closest?.(".msc-home-send,.msc-chat-send")) (window as Any).__clickAt = performance.now(); }, true));
  await throttle(context, page, 4);
  const times: number[] = [];
  // Let initial full-account backup finish before timing individual sends.
  const heavy = process.env.SMOOTH_HEAVY === "1";
  if (heavy) await page.waitForTimeout(35000);
  const seedCounts = await page.evaluate(() => (window as Any).__fx.seedCounts);
  const cloudChecks: Any[] = [];
  if (heavy && (seedCounts?.mistakes !== 400 || seedCounts?.cards !== 400 || seedCounts?.history !== 40)) failures.push("heavy seed counts mismatch");
  for (let i = 0; i < 6; i++) {
    await page.evaluate(() => { const fx = (window as Any).__fx; fx.submitAt = 0; fx.chunkChars = 400; fx.chunkMs = 5; });
    const cloudBefore = await page.evaluate(() => (window as Any).__fx.cloudRequests.length);
    await send(page, `第 ${i + 1} 问：求最小值`);
    await page.waitForFunction(() => (window as Any).__fx.submitAt > 0, null, { timeout: 60_000 });
    times.push(await page.evaluate(() => Math.round((window as Any).__fx.submitAt - (window as Any).__clickAt)));
    await idle(page);
    if (heavy) {
      // Full-conversation receipts may reset the summary debounce. Wait for the actual
      // push (including the 60s foreground poll), rather than sampling at 35s.
      await page.waitForFunction((before: number) => (window as Any).__fx.cloudRequests.slice(before)
        .some((r: Any) => r.path === "/api/cloud-backup" && r.action === "push"), cloudBefore, { timeout: 90_000 });
      await page.waitForTimeout(2000);
      const requests = await page.evaluate((before: number) => (window as Any).__fx.cloudRequests.slice(before), cloudBefore);
      const pushes = requests.filter((r: Any) => r.path === "/api/cloud-backup" && r.action === "push");
      const keys = pushes.flatMap((r: Any) => r.records.map((record: Any) => `${record.recordType}:${record.localId}:${record.updatedAt}`));
      cloudChecks.push({ pushes: pushes.length, records: keys.length, uniqueRecords: new Set(keys).size, actions: requests.map((r: Any) => `${r.path}:${r.action}`) });
      if (pushes.length !== 1 || keys.length !== 1 || keys.length !== new Set(keys).size) failures.push(`presend cloud sync missing or duplicated on send ${i + 1}`);
    }
  }
  const unmocked = await page.evaluate(() => (window as Any).__fx.unmocked);
  if (heavy && unmocked.length) failures.push("heavy fixture has unmocked API requests");
  await context.close();
  const reload = await open();
  await reload.page.evaluate(() => { (window as Any).__fx.chunkMs = 200; });
  await send(reload.page, "刷新前发的这一条");
  await reload.page.waitForFunction(() => (window as Any).__fx.submitAt > 0, null, { timeout: 60_000 });
  await reload.page.reload({ waitUntil: "load" }); await reload.page.waitForTimeout(4000);
  await reload.page.getByRole("button", { name: "暂不导入" }).click({ timeout: 800 }).catch(() => {});
  await reload.page.locator("button", { hasText: "老师" }).first().click({ timeout: 3000 }).catch(() => {});
  await reload.page.waitForTimeout(2500);
  const restored = await reload.page.evaluate(() => document.body.innerText.includes("刷新前发的这一条"));
  await reload.context.close();
  if (!restored) failures.push("presend reload did not restore pending message");
  return { heavy, seedCounts, cloudChecks, unmocked, cpuSlowdown: 4, clickToRequestMs: times, median: [...times].sort((a, b) => a - b).slice(2, 4).reduce((a, b) => a + b) / 2, reloadRestoresMessage: restored };
}

const cmd = process.argv[2];
const out: Record<string, unknown> = { base: BASE };
try {
  if (cmd === "perf" || cmd === "all") out.perf = await perf();
  if (cmd === "follow" || cmd === "all") out.follow = await follow();
  if (cmd === "profile" || cmd === "all") out.profile = await profile();
  if (cmd === "presend" || cmd === "all") out.presend = await presend();
  if (!["perf", "follow", "profile", "presend", "all"].includes(cmd)) { console.error("usage: smooth-driver.ts perf | follow | profile | presend | all"); process.exitCode = 2; }
} finally {
  await browser.close();
}
if (errors.length) out.pageErrors = errors;
if (failures.length) out.failures = failures;
console.log(JSON.stringify(out, null, 1));
if (failures.length) process.exitCode = 1;
