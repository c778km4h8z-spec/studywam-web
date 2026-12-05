// Actual AppShell, synthetic account/provider/Queue, zero external requests.
// STUDYWAM_PLAYWRIGHT_PATH=/opt/codex/runtimes/cua/lib/node_modules/playwright-core/index.mjs CHROME_PATH=/usr/bin/chromium
// node --experimental-strip-types test/browser/background-recovery-driver.ts
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createBackgroundRecoveryAppServer, BACKGROUND_RECOVERY_ORIGIN } from "./background-recovery-app-server.ts";
const { chromium } = await import(process.env.STUDYWAM_PLAYWRIGHT_PATH || "playwright");
const output = process.env.STUDYWAM_SCREENSHOTS || "/tmp/studywam-background-recovery-browser";
const sourcePaths = ["src/App.tsx", "src/ai/replyDeparture.ts", "src/ai/replyStop.ts", "src/ai/studyApi.ts", "src/ai/durableStudyReply.ts", "src/ai/replyRecoveryStorage.ts", "src/copy/replyRecovery.ts", "src/solve/useSolveSession.ts", "src/chat/useChatThread.ts", "src/explain/useExplainSession.ts", "src/localStudyStorage.ts", "src/history/historyImages.ts", "src/history/useHistoryPersistence.ts", "cloudflare/compat/_lib/study-jobs.ts", "cloudflare/compat/_lib/study-job-observer.ts", "shared/studyTurn.ts", "supabase_study_reply_background.sql", "test/browser/background-recovery-app-server.ts", "test/browser/background-recovery-app-bootstrap.ts", "test/browser/background-recovery-driver.ts"];
const sourceHashes: Record<string, string> = {};
for (const path of sourcePaths) sourceHashes[path] = createHash("sha256").update(await readFile(path)).digest("hex");
await mkdir(output, { recursive: true });
const fixture = await createBackgroundRecoveryAppServer();
await fixture.server.listen();
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/chromium", headless: true, args: ["--no-sandbox"] });
const outcomes: Record<string, unknown>[] = [];
let activePage: any;
async function command(page: any, path: string, data: unknown = {}) { const response = await page.request.post(`${BACKGROUND_RECOVERY_ORIGIN}/__background/${path}`, { data }); assert.ok(response.ok()); }
async function state(page: any) { return (await page.request.get(`${BACKGROUND_RECOVERY_ORIGIN}/__background/state`)).json(); }
async function backend(path: string, data: unknown = {}) { const response = await fetch(`${BACKGROUND_RECOVERY_ORIGIN}/__background/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) }); assert.ok(response.ok); }
async function backendDone(jobId: string) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) { const response = await fetch(`${BACKGROUND_RECOVERY_ORIGIN}/__background/state`); const value = await response.json() as { jobs: Array<{ jobId: string; status: string }> }; if (value.jobs.find(job => job.jobId === jobId)?.status === "succeeded") return; await new Promise(resolve => setTimeout(resolve, 50)); }
  throw new Error("Synthetic Queue did not finish");
}
async function history(page: any) { return page.evaluate(() => new Promise((resolve, reject) => { const open = indexedDB.open("study-wam-local", 3); open.onerror = () => reject(open.error); open.onsuccess = () => { const db = open.result; const request = db.transaction("study-sessions", "readonly").objectStore("study-sessions").getAll(); request.onsuccess = () => { db.close(); resolve(request.result); }; request.onerror = () => { db.close(); reject(request.error); }; }; })); }
async function waitSaved(page: any, text: string) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const rows = await history(page) as any[];
    if (rows.some(row => row.messages?.some((message: any) => message.role === "assistant" && String(message.displayText).includes(text) && message.generationStatus !== "incomplete"))) return;
    await page.waitForTimeout(80);
  }
  throw new Error(`Final history not saved: ${text}`);
}
async function followup(page: any, mode: string, question: string) {
  if (mode === "explain") { const details = page.locator("details.paper-explain-followup"); if (!await details.evaluate((element: HTMLDetailsElement) => element.open)) await details.locator("summary").click(); await page.locator(".msc-followup-composer input").fill(question); }
  else await page.locator(".msc-chat-composer textarea").fill(question);
  await page.locator(".msc-chat-send").click();
}
try {
  for (const width of [1280, 390]) for (const theme of ["day", "night"]) for (const mode of ["solve", "chat", "explain"]) {
    const key = `${width}-${theme}-${mode}`; const errors: string[] = []; const external: string[] = [];
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    const page = activePage = await context.newPage();
    page.on("pageerror", (error: Error) => errors.push(error.message));
    await context.route("**/*", async (route: any) => { const url = route.request().url(); if (url.startsWith(BACKGROUND_RECOVERY_ORIGIN) || url.startsWith("data:") || url.startsWith("blob:")) await route.continue(); else { external.push(url); await route.abort(); } });
    await command(page, "reset");
    await page.goto(`${BACKGROUND_RECOVERY_ORIGIN}${mode === "solve" ? "/" : `/${mode}`}?theme=${theme}`);
    await page.locator(".msc-app").waitFor();
    if (width === 1280) await page.locator(".msc-desktop-sidebar").waitFor(); else await page.locator(".msc-mobile-menu").waitFor();
    if (mode === "explain") {
      await command(page, "scenario", { text: JSON.stringify({ verdict: "Compare coordinates.", correct: ["You used y=x."], missed: ["State both coordinates."], next: "Compare them.", score: { earned: 2, total: 4 }, annotations: [] }) });
      const toggle = page.locator(".msc-problem-bar-toggle-button"); if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
      await page.locator("#explain-problem-input").fill("Given y=x, compare two coordinates.");
      await page.locator(".msc-explanation-input").fill("I compared y=x for both coordinates.");
      await page.locator(".msc-session-primary").click();
      await page.locator(".msc-feedback-grid").waitFor();
    }
    const prefix = `${key} Live prefix. `; const tail = `${key} Durable final answer.`; const text = prefix + tail;
    await command(page, "scenario", { text, holdAfter: prefix.length });
    if (mode === "solve") { await page.locator(".msc-home-composer textarea").fill(`Question ${key}: compare 1 < 2.`); await page.locator(".msc-home-send").click(); }
    else await followup(page, mode, `Question ${key}: compare 1 < 2.`);
    await page.waitForFunction((prefix: string) => document.body.innerText.includes(prefix.trim()), prefix);
    assert.ok(!await page.locator("body").innerText().then((body: string) => body.includes(tail)), "Incremental text must appear before full result");
    const before = await state(page); const currentJob = before.jobs.at(-1); assert.equal(currentJob.held, true);
    const beforeHistory = await history(page) as any[]; const original = beforeHistory.find(row => row.historyType === mode); assert.ok(original, "History exists before admission");
    await page.screenshot({ path: `${output}/incremental-${key}.png` });
    await page.evaluate(() => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" }); document.dispatchEvent(new Event("visibilitychange")); window.dispatchEvent(new Event("pagehide")); });
    await page.waitForTimeout(100);
    assert.equal((await state(page)).cancels, 0, "Hiding never requests explicit Stop");
    await page.reload();
    await page.locator(".msc-app").waitFor();
    await page.waitForFunction((prefix: string) => document.body.innerText.includes(prefix.trim()), prefix);
    assert.equal((await state(page)).providerCalls, before.providerCalls, "Reload observes original provider execution");
    await command(page, "release", { jobId: currentJob.jobId });
    await page.waitForFunction((tail: string) => document.body.innerText.includes(tail) && !document.querySelector(".msc-line-item-pending"), tail);
    await waitSaved(page, tail);
    const after = await state(page); const restored = (await history(page) as any[]).find(row => row.id === original.id);
    await writeFile(`${output}/probe-${key}.json`, JSON.stringify({ beforeHistory, original, restored, after }, null, 2));
    const finalMessage = restored.messages.find((message: any) => String(message.displayText).includes(tail));
    assert.equal(finalMessage.generationStatus, undefined); assert.equal(finalMessage.displayText.split(prefix.trim()).length - 1, 1, "Replay replaces same reply, no repeated prefix");
    assert.equal(after.providerCalls, before.providerCalls); assert.equal(after.submits, before.submits, "Recovery never re-admits an existing job");
    assert.ok(after.observerOpens >= before.observerOpens + 1, "Reload reconnects read-only observer");
    const geometry = await page.evaluate(() => ({ width: innerWidth, documentWidth: document.documentElement.scrollWidth, theme: document.querySelector(".msc-app")?.getAttribute("data-theme"), sidebar: !!document.querySelector(".msc-desktop-sidebar")?.getClientRects().length, mobileMenu: !!document.querySelector(".msc-mobile-menu")?.getClientRects().length }));
    assert.ok(geometry.documentWidth <= width + 1); assert.equal(geometry.theme, theme);
    const additional: string[] = [];
    if (key === "1280-day-chat") {
      const offlinePrefix = "Offline prefix. ", offlineTail = "Recovered after network returned.";
      await command(page, "scenario", { text: offlinePrefix + offlineTail, holdAfter: offlinePrefix.length });
      await followup(page, mode, "Keep the same task during an offline interruption.");
      await page.waitForFunction(() => document.body.innerText.includes("Offline prefix."));
      const offlineBefore = await state(page); const offlineJob = offlineBefore.jobs.at(-1);
      await context.setOffline(true); await backend("disconnect"); await backend("release", { jobId: offlineJob.jobId }); await backendDone(offlineJob.jobId);
      await context.setOffline(false);
      await page.waitForFunction(() => document.body.innerText.includes("Recovered after network returned.")); await waitSaved(page, offlineTail);
      const offlineAfter = await state(page); assert.equal(offlineAfter.providerCalls, offlineBefore.providerCalls); assert.equal(offlineAfter.submits, offlineBefore.submits);
      additional.push("offline + observer loss -> online restores original result without admission");
      const stoppedPrefix = "Stopped prefix. ", stoppedTail = "This late stopped answer must not appear.";
      await command(page, "scenario", { text: stoppedPrefix + stoppedTail, holdAfter: stoppedPrefix.length });
      await followup(page, mode, "Stop delivery of this reply explicitly."); await page.waitForFunction(() => document.body.innerText.includes("Stopped prefix."));
      const stopBefore = await state(page); const stopJob = stopBefore.jobs.at(-1);
      await page.locator(".msc-chat-send").click(); await page.locator(".msc-confirm-dialog .msc-btn-primary").click();
      const cancelDeadline = Date.now() + 10_000;
      while ((await state(page)).cancels === 0 && Date.now() < cancelDeadline) await page.waitForTimeout(50);
      assert.equal((await state(page)).cancels, 1); await backend("release", { jobId: stopJob.jobId }); await backendDone(stopJob.jobId);
      assert.ok(!await page.locator("body").innerText().then((body: string) => body.includes(stoppedTail)));
      assert.ok(!(await history(page) as any[]).some(row => row.messages?.some((message: any) => String(message.displayText).includes(stoppedTail))));
      additional.push("explicit Stop suppresses late result while original synthetic executor finishes once");
      const switchPrefix = "Account boundary prefix. ", switchTail = "Original account only result.";
      await command(page, "scenario", { text: switchPrefix + switchTail, holdAfter: switchPrefix.length });
      await followup(page, mode, "Continue only for the original account."); await page.waitForFunction(() => document.body.innerText.includes("Account boundary prefix."));
      const switchBefore = await state(page); const switchJob = switchBefore.jobs.at(-1);
      await page.evaluate(() => (window as any).switchFixtureOwner("different-synthetic-owner"));
      await backend("release", { jobId: switchJob.jobId }); await backendDone(switchJob.jobId);
      assert.ok(!await page.locator("body").innerText().then((body: string) => body.includes(switchTail)));
      assert.ok(!(await history(page) as any[]).some(row => row.ownerId === "different-synthetic-owner" && row.messages?.some((message: any) => String(message.displayText).includes(switchTail))));
      await page.evaluate(() => (window as any).switchFixtureOwner("notebooks-local-acceptance"));
      await page.waitForFunction(() => document.body.innerText.includes("Original account only result.")); await waitSaved(page, switchTail);
      const switchAfter = await state(page); assert.equal(switchAfter.providerCalls, switchBefore.providerCalls); assert.equal(switchAfter.submits, switchBefore.submits);
      additional.push("account switch isolates late results; signing back in restores original job");
    }
    assert.deepEqual(await page.evaluate(() => (window as any).backgroundRecoveryFixture.unmocked), []); assert.deepEqual(errors, []); assert.deepEqual(external, []);
    await page.screenshot({ path: `${output}/recovered-${key}.png` });
    outcomes.push({ key, passed: true, geometry, originalSessionId: original.id, originalJobId: currentJob.jobId, providerCalls: after.providerCalls, observerOpens: after.observerOpens, observerCancels: after.observerCancels, additional });
    console.log(JSON.stringify(outcomes.at(-1))); await context.close();
  }
  for (const path of sourcePaths) assert.equal(createHash("sha256").update(await readFile(path)).digest("hex"), sourceHashes[path], `Acceptance source changed during the browser run: ${path}`);
  await writeFile(`${output}/results.json`, JSON.stringify({ scope: "Synthetic Queue/AppShell browser lifecycle; no real device, provider, database or external API", sourceHashes, outcomes }, null, 2));
} catch (error) { if (activePage && !activePage.isClosed()) { await activePage.screenshot({ path: `${output}/failure.png` }); await writeFile(`${output}/failure.txt`, String(error) + "\n" + await activePage.locator("body").innerText()); await writeFile(`${output}/failure-state.json`, JSON.stringify({ history: await history(activePage), server: await state(activePage) }, null, 2)); } throw error; }
finally { await browser.close(); await fixture.close(); }
