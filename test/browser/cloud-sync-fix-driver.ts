import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createCloudSyncFixServer, CLOUD_SYNC_FIX_ORIGIN } from "./cloud-sync-fix-app-server.ts";
const { chromium } = await import(process.env.STUDYWAM_PLAYWRIGHT_PATH || "playwright");
const output = process.env.STUDYWAM_SCREENSHOTS || "docs/verification/cloud-sync-fix";
await mkdir(output, { recursive: true });
const server = await createCloudSyncFixServer(); await server.listen();
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/chromium", headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const results: Record<string, unknown>[] = [];
try {
  for (const width of [1280, 390]) for (const theme of ["day", "night"]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await context.newPage(); const errors: string[] = []; const external: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    await page.route("**/*", (route: any) => { const url = new URL(route.request().url()); if (url.origin !== CLOUD_SYNC_FIX_ORIGIN) { external.push(url.href); return route.abort(); } return route.continue(); });
    await page.goto(`${CLOUD_SYNC_FIX_ORIGIN}/backup?theme=${theme}`);
    await page.waitForFunction(() => (window as any).cloudSyncFixFixture.pushes >= 3);
    const failed = await page.evaluate(() => { const f = (window as any).cloudSyncFixFixture; return { pushes: f.pushes, state: f.controller.getState(), queue: JSON.parse(localStorage.getItem(`studywam-cloud-sync-queue-v1:${f.owner}`) || "null") }; });
    assert.ok(failed.state.pendingCount > 0); assert.equal(failed.state.permanentCount, 0);
    assert.equal(failed.queue.version, 2); assert.equal(failed.queue.retryPolicyVersion, 3);
    await page.locator(".msc-cloud-backup").waitFor();
    await page.screenshot({ path: `${output}/${width}-${theme}-pending.png`, fullPage: true });
    // Restart the real application while still failing. It must retain pending.
    await page.reload(); await page.waitForFunction(() => (window as any).cloudSyncFixFixture.pushes >= 1);
    assert.ok(await page.evaluate(() => (window as any).cloudSyncFixFixture.controller.getState().pendingCount > 0));
    await page.evaluate(async () => { const f = (window as any).cloudSyncFixFixture; f.fail = false; window.dispatchEvent(new Event("pageshow")); await f.controller.flush(); });
    await page.waitForFunction(() => (window as any).cloudSyncFixFixture.controller.getState().pendingCount === 0);
    // A slow-clock summary appears after the completed pull's display time.
    await page.evaluate(() => {
      const f = (window as any).cloudSyncFixFixture;
      f.cloud.push({ recordType: "history", localId: "late-summary", subject: "math", updatedAt: "2020-01-01T00:00:00.000Z", createdAt: "2020-01-01T00:00:00.000Z", payload: { title: "Late saved title", question: "Late offline question", conclusion: "Recovered summary answer", historyType: "solve" } });
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" }); document.dispatchEvent(new Event("visibilitychange"));
    });
    const hiddenPulls = await page.evaluate(() => (window as any).cloudSyncFixFixture.pulls);
    await page.evaluate(async () => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" }); document.dispatchEvent(new Event("visibilitychange"));
      await (window as any).cloudSyncFixFixture.controller.flush();
    });
    const resumed = await page.evaluate(async () => {
      const f = (window as any).cloudSyncFixFixture;
      const { readAllHistorySessionsRaw } = await import("/src/localStudyStorage.ts" as string);
      return { pulls: f.pulls, title: (await readAllHistorySessionsRaw(f.owner)).find((s: any) => s.id === "late-summary")?.title, state: f.controller.getState(), external: f.external };
    });
    assert.ok(resumed.pulls > hiddenPulls); assert.equal(resumed.title, "Late saved title");
    // Browser offline events must keep a newly queued item pending, then upload
    // on online without a manual retry button.
    await context.setOffline(true);
    await page.evaluate(async () => { const f = (window as any).cloudSyncFixFixture;
      f.controller.schedule([{ recordType: "flashcard", localId: "offline-card", subject: "math", updatedAt: "2026-10-13T00:00:00.000Z", payload: { front: "Offline", back: "Recovered" } }]); await f.controller.flush(); });
    const offline = await page.evaluate(() => (window as any).cloudSyncFixFixture.controller.getState()); assert.equal(offline.pendingCount, 1);
    await context.setOffline(false); await page.waitForFunction(() => (window as any).cloudSyncFixFixture.controller.getState().pendingCount === 0);
    await page.locator(".msc-cloud-sync-button").click();
    await page.waitForFunction(() => !(document.querySelector(".msc-cloud-sync-button") as HTMLButtonElement)?.disabled);
    await page.waitForFunction(() => /Books 1|书本 1/.test(document.querySelector(".msc-cloud-status")?.textContent || ""));
    const summary = await page.evaluate(() => {
      const f = (window as any).cloudSyncFixFixture;
      return { cache: JSON.parse(localStorage.getItem(`msc-cloud-backup-status-v1:${f.owner}`) || "null"), text: document.querySelector(".msc-cloud-status")?.textContent };
    });
    assert.equal(summary.cache.status.counts.notebook, 1); assert.equal(summary.cache.status.total, 4);
    await page.screenshot({ path: `${output}/${width}-${theme}-recovered.png`, fullPage: true });
    assert.deepEqual(errors, []); assert.deepEqual(external, []); assert.deepEqual(resumed.external, []);
    assert.ok(await page.locator(width === 1280 ? ".msc-desktop-sidebar" : ".msc-mobile-menu").count());
    results.push({ width, theme, failed, resumed, offline, summary, errors, external, browser: browser.version() });
    await context.close();
  }
  await writeFile(`${output}/browser-results.json`, JSON.stringify({ source: "full main application + synthetic auth/API; simulated Chromium lifecycle/network only", results }, null, 2));
} finally { await browser.close(); await server.close(); }
